//! Without a window, for the tests (`tools/compare.mjs`).

use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};

use serde_json::json;
use videocat_core::cancel::Cancel;
use videocat_core::config::Companion;
use videocat_core::drives::{self, Target};
use videocat_core::js;
use videocat_core::media::{DEFAULT_WIDTH, Reader, Take, Tools};
use videocat_core::own_folder::OwnFolder;
use videocat_core::patience::Patience;
use videocat_core::text::compact_file_label;
use videocat_core::walk::{self, Found, Issue, Stamp, Visitor};

use crate::forecast;
use crate::reference::{Program, Reference};
use crate::report::{Context, shareable, with_names};
use crate::review::{Readers, review_drive};

const USAGE: &str = "videocat-reader walk --root R
videocat-reader analyze --ffmpeg F --ffprobe P --work W   (a path per line on the standard input)
videocat-reader review --root R --state S --ffmpeg F --ffprobe P --work W --sample N [--node N --script S]
videocat-reader forecast --root R --app-data A --local-app-data L --own O   (prints the forecast it saved)
videocat-reader check --root R --app-data A --local-app-data L --own O";

struct Lines;

fn say(value: serde_json::Value) {
    // The other side closed: there is nobody to tell.
    let _ = writeln!(std::io::stdout(), "{value}");
}

impl Visitor for Lines {
    fn wants(&mut self, _relative: &str) -> bool {
        true
    }

    fn video(&mut self, found: Found, stamp: Stamp) {
        say(json!({
            "relativePath": found.relative,
            "path": found.path,
            "sizeBytes": stamp.size,
            "modifiedAtMs": js::json_number(stamp.modified_ms),
            "createdAtMs": js::json_number(stamp.created_ms),
        }));
    }

    fn issue(&mut self, issue: Issue) {
        say(json!({ "issue": format!("{:?}", issue.problem), "relativePath": issue.relative, "detail": issue.detail }));
    }
}

pub fn run(args: &[String]) -> Result<(), String> {
    let option = |name: &str| {
        let at = args.iter().position(|arg| arg.strip_prefix("--") == Some(name));
        at.and_then(|at| args.get(at + 1))
            .cloned()
            .ok_or_else(|| format!("--{name}?\n{USAGE}"))
    };
    let tools = || {
        Ok::<_, String>(Tools {
            ffmpeg: option("ffmpeg")?.into(),
            ffprobe: option("ffprobe")?.into(),
        })
    };
    let work = || OwnFolder::open(Path::new(&option("work")?)).map_err(|error| error.to_string());
    let cancel = Cancel::default();
    let never = "nobody cancels it";
    match args.first().map(String::as_str) {
        Some("walk") => {
            let mut patience = Patience::new(cancel);
            walk::walk(Path::new(&option("root")?), ".", &mut patience, &mut Lines).expect(never);
        }
        Some("analyze") => {
            let (tools, work) = (tools()?, work()?);
            for (index, line) in std::io::stdin().lock().lines().enumerate() {
                let source = PathBuf::from(line.map_err(|error| error.to_string())?);
                let folder = work
                    .folder(&format!("v{index:04}"))
                    .map_err(|error| error.to_string())?;
                let reader = Reader {
                    take: Take::FramesAndFingerprint,
                    tools: &tools,
                    folder: &folder,
                    width: DEFAULT_WIDTH,
                    cancel: &cancel,
                };
                let analyzed = reader
                    .analyze(&source, &compact_file_label(&source.to_string_lossy()))
                    .expect(never);
                let mut value = analyzed.to_json();
                value["path"] = json!(source);
                value["folder"] = json!(folder.path());
                say(value);
            }
        }
        Some("review") => {
            let (tools, work) = (tools()?, work()?);
            let program = option("node").ok().zip(option("script").ok());
            let mut reference = program.map(|(node, script)| {
                Reference::new(Program {
                    node: node.into(),
                    script: script.into(),
                })
            });
            let target = Target {
                disk_id: "cli".into(),
                name: "cli".into(),
                root: option("root")?.into(),
                scan_roots: vec![".".into()],
                ignored: false,
            };
            let sample = option("sample")?.parse().map_err(|_| "--sample?")?;
            let readers = Readers {
                tools: &tools,
                reference: reference.as_mut(),
                work: &work,
                cancel: &cancel,
            };
            let reviewed = review_drive(&target, Path::new(&option("state")?), sample, readers, &mut |_| {});
            print!(
                "{}\n{}",
                shareable(&Context::default(), &reviewed),
                with_names(&reviewed)
            );
        }
        Some(action @ ("forecast" | "check")) => {
            let companion = Companion::find(Path::new(&option("app-data")?), Path::new(&option("local-app-data")?));
            let target =
                drives::target_at(Path::new(&option("root")?), &companion).ok_or("no marker in that folder")?;
            let own = OwnFolder::open(Path::new(&option("own")?)).map_err(|error| error.to_string())?;
            let context = Context::default();
            if action == "check" {
                let told = forecast::check(&companion, &target, &own, &context, &cancel)?;
                print!("{}\n{}", told.share, told.names);
            } else {
                let told = forecast::run(&companion, &target, &own, &context, &cancel, &mut |_| {})?;
                eprint!("{}\n{}", told.share, told.names);
                print!("{}", forecast::saved(&own, &target.disk_id).expect("just saved"));
            }
        }
        _ => return Err(USAGE.into()),
    }
    Ok(())
}
