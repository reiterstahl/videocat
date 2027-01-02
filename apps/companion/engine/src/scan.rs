//! One scan: the drive is walked once, compared with what was noted, and what is new is read by
//! several readers while the clerk tells the catalog. The same results as `runScanUnreported` in
//! `apps/agent-windows/src/index.ts`; `tools/scan.mjs` checks it.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::sync_channel;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use videocat_core::cancel::{Cancel, Cancelled};
use videocat_core::media::{DEFAULT_WIDTH, Tools};
use videocat_core::moves::Candidates;
use videocat_core::own_folder::{OwnFolder, is_plain_name};
use videocat_core::patience::Patience;
use videocat_core::process;
use videocat_core::said;
use videocat_core::state::{Scanned, State};
use videocat_core::survey::{Catalog, survey};
use videocat_core::text::bounded_text;
use videocat_core::walk::STAT_LIMIT;
use videocat_server::changes::Change;
use videocat_server::{Client, Failure, answers};

use crate::clerk::{Clerk, STATE_FILE};
use crate::order::Order;
use crate::plan::{Busy, Plan};
use crate::read::{Job, read_videos};
use crate::shared::{Drive, Shared};
use crate::summary::Summary;
use crate::times::Times;
use crate::voice::Voice;

/// Why a scan did not get to its end.
#[derive(Debug, Clone, PartialEq)]
pub enum Stop {
    /// The Companion closed, or a setting made it stop.
    Asked,
    /// The server refused something or did not answer.
    Server(String),
    /// Unplugged, or another one took its letter.
    DriveGone,
    /// This engine could not do its work: the current one does the next scan.
    Fault(String),
}

impl From<Cancelled> for Stop {
    fn from(_: Cancelled) -> Self {
        Self::Asked
    }
}

impl From<Failure> for Stop {
    fn from(failure: Failure) -> Self {
        match failure {
            Failure::Cancelled => Self::Asked,
            other => Self::Server(other.to_string()),
        }
    }
}

pub fn now_ms() -> f64 {
    let now = SystemTime::now().duration_since(UNIX_EPOCH);
    now.map_or(0.0, |since| since.as_millis() as f64)
}

pub fn run(order: Order, voice: Voice, cancel: &Cancel) -> Result<(), Stop> {
    let started = Instant::now();
    let began_at = now_ms();
    let times = Times::default();
    let Order {
        connection,
        root,
        disk_name,
        scan_roots,
        ..
    } = order;
    let drive = Drive {
        root: root.clone(),
        marker_id: order.marker_id,
    };
    let mut patience = Patience::new(cancel.clone());
    drive.check(&mut patience)?;

    voice.info(said!(
        "Escaneo con el motor nuevo (versión {version}).",
        version = env!("CARGO_PKG_VERSION")
    ));
    let client = Client::new(connection, "VideoCAT-Companion-engine", move |retry| {
        let said = said!(
            "Intento {attempt}/{retries} falló para {url} ({error}). Reintentando en {waitMs}ms.",
            attempt = retry.attempt,
            retries = retry.attempts,
            url = retry.path,
            error = bounded_text(retry.problem, 200),
            waitMs = retry.wait.as_millis()
        );
        voice.warn(said);
    });

    let registration = registration(
        &root,
        &disk_name,
        order.volume_id.as_deref(),
        order.volume_label,
        &mut patience,
    )?;
    // The clerk starts without a scan: it only tells the first two things.
    let state_root = OwnFolder::open(&order.state_root).map_err(|error| Stop::Fault(error.to_string()))?;
    let mut clerk = Clerk {
        client: &client,
        voice,
        times: &times,
        cancel,
        disk_id: String::new(),
        scan_id: String::new(),
        books: state_root.clone(),
        state: State::default(),
        batch_size: order.batch,
        batch: Vec::new(),
        problems: Vec::new(),
        uploaded: 0,
        failed: 0,
    };
    let identifier = |answer: &Value, of: &str| {
        let id = answer.get(of).and_then(|of| of.get("id")).and_then(Value::as_str);
        id.map(String::from)
            .ok_or_else(|| Stop::Server(format!("Al servidor le faltó «{of}» en su respuesta.")))
    };
    clerk.disk_id = identifier(&clerk.tell(Change::RegisterDrive, &registration)?, "disk")?;

    let books = order.volume_id.as_deref().unwrap_or(&clerk.disk_id);
    if !is_plain_name(books) {
        return Err(Stop::Fault(
            "el identificador del disco no sirve como nombre de carpeta".into(),
        ));
    }
    clerk.books = state_root
        .folder(books)
        .map_err(|error| Stop::Fault(error.to_string()))?;
    // One that cannot be read starts again from what the server has.
    let noted = State::read(&clerk.books.path().join(STATE_FILE));
    clerk.state = noted.ok().flatten().unwrap_or_default();
    if clerk.state.scanned == Scanned::Untold {
        clerk.state.scanned = Scanned::NotYet;
    }
    let mut catalog = Catalog::default();
    match answers::index(&client, &clerk.disk_id, cancel) {
        Ok((files, read_again)) => (catalog.files, catalog.read_again) = (files, read_again),
        // Without one nor the other, every video would look new and the whole drive would be read again.
        Err(failure) if failure == Failure::Cancelled || clerk.state.completed.is_empty() => return Err(failure.into()),
        Err(failure) => voice.warn(said!(
            "No se pudo reconstruir el estado desde el servidor; se usara el estado local: {error}",
            error = failure
        )),
    }
    ask_for_repairs(
        &mut catalog,
        &client,
        &clerk.disk_id,
        order.make_frames,
        order.repair_frames,
        voice,
        cancel,
    )?;
    let restored = catalog.correct(&mut clerk.state);
    if !catalog.read_again.is_empty() {
        voice.info(said!(
            "Se vuelven a leer {length} archivo(s) con problema de lectura, a pedido de la web.",
            length = catalog.read_again.len()
        ));
    }
    if restored > 0 {
        clerk.save()?;
        voice.info(said!(
            "Estado de escaneo reconstruido desde el servidor: {restoredStateEntries} archivo(s).",
            restoredStateEntries = restored
        ));
    }
    if !catalog.frames.is_empty() {
        voice.info(said!(
            "Reparacion automatica: {size} video(s) tienen miniaturas faltantes o de otro tamaño ({width} px) y se volveran a procesar.",
            size = catalog.frames.len(), width = catalog.frame_width
        ));
    }
    if !catalog.fingerprints.is_empty() {
        voice.info(said!(
            "Analisis de duplicados: {size} video(s) necesitan una huella visual.",
            size = catalog.fingerprints.len()
        ));
    }
    let start = json!({ "diskId": clerk.disk_id, "rootPath": root.to_string_lossy() });
    clerk.scan_id = identifier(&clerk.tell(Change::StartScan, &start)?, "scan")?;
    times.add("server", started.elapsed(), 1);

    let paths: Vec<String> = scan_roots
        .iter()
        .map(|inside| if inside == "." { root.clone() } else { root.join(inside) })
        .map(|path| path.display().to_string())
        .collect();
    for path in &paths {
        voice.info(said!("Contando videos en {scanPath}", scanPath = path));
    }
    let mut walked = times.measure("count", || {
        survey(
            &root,
            &scan_roots,
            &clerk.state,
            &catalog,
            now_ms(),
            &mut patience,
            &mut |_| {},
        )
    })?;
    // Whatever it found, a drive that left in the middle says nothing about its videos.
    drive.check(&mut patience)?;

    voice.info(said!("Escaneo iniciado: {id}", id = clerk.scan_id));
    voice.info(said!("Raiz del disco: {diskRoot}", diskRoot = root.display()));
    voice.info(said!("Rutas: {scanTargets}", scanTargets = paths.join(", ")));
    voice.info(said!("Disco: {diskName}", diskName = disk_name));
    if let Some(id) = &drive.marker_id {
        voice.info(said!("diskId marcador: {diskId}", diskId = id));
    }
    voice.info(said!("Concurrencia: {concurrency}", concurrency = order.readers));
    voice.info(said!(
        "Videos encontrados: {total}. Pendientes: {pending}. Ya omitidos por estado local: {skipped}.",
        total = walked.videos,
        pending = walked.to_read,
        skipped = walked.skipped
    ));
    if walked.to_read > 0 {
        voice.info(said!(
            "{diskName}: {pending} de {total} video(s) por leer.",
            diskName = disk_name,
            pending = walked.to_read,
            total = walked.videos
        ));
    }

    if !is_plain_name(&clerk.scan_id) {
        return Err(Stop::Server(
            "El servidor dio un identificador de escaneo que no es válido.".into(),
        ));
    }
    let frames = state_root
        .folder("temporary-thumbnails")
        .and_then(|folder| folder.folder(&clerk.scan_id))
        .map_err(|error| Stop::Fault(error.to_string()))?;
    let shared = Shared {
        drive: drive.clone(),
        tools: &order.tools,
        file_limit: order.file_limit,
        frame_width: catalog.frame_width,
        voice,
        times: &times,
        cancel: cancel.clone(),
        reason: Mutex::new(None),
        frames: frames.clone(),
        folder_sizes: Mutex::new(HashMap::new()),
        total: AtomicUsize::new(walked.to_read),
        started: AtomicUsize::new(0),
        missing_tool: OnceLock::new(),
        waiting_for_tool: AtomicUsize::new(0),
        left_out: AtomicUsize::new(0),
    };
    let pending = std::mem::take(&mut walked.pending);
    let candidates = Candidates::new(&clerk.state.completed);
    let mut plan = Plan {
        shared: &shared,
        catalog: &catalog,
        make_frames: order.make_frames,
        disk_name: &disk_name,
        busy: Busy::over(order.busy),
        told_busy: false,
        still_copying: 0,
        without_frames: 0,
        moved: 0,
    };

    let (to_clerk, notes) = sync_channel(order.batch);
    let (to_readers, jobs) = sync_channel::<Job>(0);
    let jobs = Arc::new(Mutex::new(jobs));
    thread::scope(|scope| {
        for number in 0..order.readers {
            let (jobs, to_clerk, shared) = (jobs.clone(), to_clerk.clone(), &shared);
            scope.spawn(move || {
                if let Err(stop) = read_videos(shared, number, &jobs, &to_clerk) {
                    shared.stop(stop);
                }
            });
        }
        // Only the readers keep it: when they end, nobody waits for one of them any more.
        drop(jobs);
        let (clerk, shared) = (&mut clerk, &shared);
        scope.spawn(move || {
            if let Err(stop) = clerk.listen(notes) {
                shared.stop(stop);
            }
        });
        if let Err(stop) = plan.hand_out(&walked.issues, pending, &candidates, &to_readers, &to_clerk) {
            shared.stop(stop);
        }
        drop((to_readers, to_clerk));
    });
    let Plan {
        still_copying,
        without_frames,
        moved,
        ..
    } = plan;
    let _ = frames.discard();
    if let Some(stop) = shared.reason.lock().expect("every thread ended").take() {
        return Err(stop);
    }
    cancel.check()?;
    drive.check(&mut patience)?;

    let waiting_for_tool = shared.waiting_for_tool.load(Ordering::Relaxed);
    let complete = !walked.incomplete && shared.left_out.load(Ordering::Relaxed) == 0;
    // Nothing left for the next check: every video on the drive is noted, or at risk.
    if still_copying == 0 && waiting_for_tool == 0 {
        clerk.state.scanned = Scanned::Since(began_at);
    }
    clerk.save()?;
    let finishing = Instant::now();
    clerk.upload_problems()?;
    let seen: Vec<&String> = walked.seen.iter().collect();
    let reactivated = clerk.tell_seen(&seen)?;
    let roots: Vec<String> = scan_roots.iter().map(|inside| inside.replace('\\', "/")).collect();
    let finish = json!({ "scanId": clerk.scan_id, "reconcile": complete, "scanRoots": roots });
    let finished = clerk.tell(Change::FinishScan, &finish)?;
    times.add("server", finishing.elapsed(), 1);

    Summary {
        disk_name: &disk_name,
        walked: &walked,
        uploaded: clerk.uploaded,
        failed: clerk.failed,
        moved,
        still_copying,
        without_frames,
        waiting_for_tool,
        missing_tool: shared.missing_tool.get().unwrap_or(&"ffprobe"),
    }
    .tell(voice);
    let total = started.elapsed();
    voice.times(json!({
        "totalMs": total.as_secs_f64() * 1000.0,
        "found": walked.videos,
        "read": times.count("metadata"),
        "concurrency": order.readers,
        "toolStartMs": if times.count("frames") > 0 { tool_start(&order.tools, cancel) } else { None },
        "stages": times.to_json(),
    }));
    if complete {
        let absent = finished
            .get("reconciliation")
            .and_then(|it| it.get("markedAbsent"))
            .and_then(Value::as_u64);
        voice.info(said!(
            "Conciliacion terminada: {markedAbsent} ausente(s), {reactivated} reactivado(s).",
            markedAbsent = absent.unwrap_or(0),
            reactivated = reactivated
        ));
    } else {
        voice.warn(said!(
            "Conciliacion omitida: la pasada tuvo errores de acceso y no es seguro declarar archivos ausentes."
        ));
    }
    Ok(())
}

/// The drive as the catalog keeps it.
fn registration(
    root: &Path,
    name: &str,
    volume_id: Option<&str>,
    volume_label: Option<String>,
    patience: &mut Patience,
) -> Result<Value, Stop> {
    let text = root.to_string_lossy();
    let letter = match text.as_bytes() {
        [letter, b':', ..] if letter.is_ascii_alphabetic() => Some(&text[..2]),
        _ => None,
    };
    let mut drive = json!({ "name": name, "driveLetter": letter });
    // The server takes these missing, but not null.
    if let Some(id) = volume_id {
        drive["volumeId"] = id.into();
    }
    if let Some(label) = volume_label {
        drive["volumeLabel"] = label.into();
    }
    let root = root.to_path_buf();
    let space = patience.within(STAT_LIMIT, move || videocat_system::volume(&root))?;
    if let Some(space) = space.flatten() {
        drive["totalBytes"] = space.total.into();
        drive["freeBytes"] = space.free.into();
        if cfg!(windows) {
            drive["fileSystem"] = "windows".into();
        }
    }
    Ok(drive)
}

/// What cannot be asked is left for the next scan: it never stops this one.
fn ask_for_repairs(
    catalog: &mut Catalog,
    client: &Client,
    disk_id: &str,
    make_frames: bool,
    repair_frames: bool,
    voice: Voice,
    cancel: &Cancel,
) -> Result<(), Stop> {
    catalog.frame_width = DEFAULT_WIDTH;
    // Asked even without repairs: new and changed videos also get frames at the drive's width.
    if make_frames {
        match answers::frames(client, disk_id, cancel) {
            Ok((frames, width)) => {
                catalog.frame_width = width;
                if repair_frames {
                    catalog.frames = frames;
                }
            }
            Err(Failure::Cancelled) => return Err(Stop::Asked),
            Err(failure) => voice.warn(said!(
                "No se pudo consultar la reparacion de miniaturas; el escaneo normal continuara: {error}",
                error = failure
            )),
        }
    }
    match answers::fingerprints(client, disk_id, cancel) {
        Ok(fingerprints) => catalog.fingerprints = fingerprints,
        Err(Failure::Cancelled) => return Err(Stop::Asked),
        Err(Failure::UnknownRequest) => voice.info(said!(
            "El servidor actual no incluye la reparacion de huellas visuales. Actualiza el contenedor server y reinicia el Companion para activarla."
        )),
        Err(failure) => voice.warn(said!(
                "No se pudo consultar la cola de huellas visuales; el escaneo normal continuara: {error}",
                error = failure
            )),
    }
    Ok(())
}

/// How long FFmpeg takes just to start: each frame pays it once.
fn tool_start(tools: &Tools, cancel: &Cancel) -> Option<f64> {
    let started = Instant::now();
    let args = ["-version".to_string()];
    let answer = process::run(&tools.ffmpeg, &args, 1024 * 1024, Duration::from_secs(10), cancel);
    matches!(answer, Ok(Ok(_))).then(|| started.elapsed().as_secs_f64() * 1000.0)
}
