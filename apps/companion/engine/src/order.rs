//! What the Companion asks for. It already chose the drive and found FFmpeg.

use std::path::PathBuf;
use std::time::Duration;

use serde_json::Value;
use videocat_core::media::Tools;
use videocat_server::Connection;

pub struct Order {
    pub connection: Connection,
    pub root: PathBuf,
    pub disk_name: String,
    /// The marker's identifier, which is how the server knows the drive.
    pub volume_id: Option<String>,
    pub volume_label: Option<String>,
    /// The marker at the root has to keep saying this. `None`: a folder added by hand, without one.
    pub marker_id: Option<String>,
    /// From the root; `.` is the whole drive.
    pub scan_roots: Vec<String>,
    pub state_root: PathBuf,
    pub tools: Tools,
    /// Videos read at the same time.
    pub readers: usize,
    pub batch: usize,
    pub make_frames: bool,
    /// Also the frames that the server asks to make again.
    pub repair_frames: bool,
    pub file_limit: Duration,
    /// A drive that receives more than this, in bytes per second, is busy.
    pub busy: f64,
}

impl Order {
    pub fn parse(line: &str) -> Result<Self, String> {
        let value: Value = serde_json::from_str(line).map_err(|error| error.to_string())?;
        let maybe = |key: &str| value.get(key).and_then(Value::as_str).filter(|text| !text.is_empty());
        let text = |key: &str| maybe(key).map(String::from).ok_or_else(|| format!("le falta «{key}»"));
        let number = |key: &str| {
            let number = value.get(key).and_then(Value::as_f64);
            number
                .filter(|number| *number > 0.0)
                .ok_or_else(|| format!("le falta «{key}»"))
        };
        let flag = |key: &str| value.get(key).and_then(Value::as_bool).unwrap_or(false);
        let roots = value.get("scanRoots").and_then(Value::as_array);
        let roots: Option<Vec<String>> = roots
            .into_iter()
            .flatten()
            .map(|root| root.as_str().filter(|root| is_inside(root)).map(on_this_system))
            .collect();
        let scan_roots = roots
            .filter(|roots| !roots.is_empty())
            .ok_or("sus carpetas no son válidas")?;
        Ok(Self {
            connection: Connection::given(
                text("server")?,
                text("credential")?,
                maybe("companionId").map(String::from),
            ),
            root: text("root")?.into(),
            disk_name: text("diskName")?,
            volume_id: maybe("volumeId").map(String::from),
            volume_label: maybe("volumeLabel").map(String::from),
            marker_id: maybe("markerId").map(String::from),
            scan_roots,
            state_root: text("stateRoot")?.into(),
            tools: Tools {
                ffmpeg: text("ffmpeg")?.into(),
                ffprobe: text("ffprobe")?.into(),
            },
            readers: number("concurrency")?.clamp(1.0, 16.0) as usize,
            batch: number("batchSize")?.clamp(1.0, 200.0) as usize,
            make_frames: flag("thumbnails"),
            repair_frames: flag("repairThumbnails"),
            file_limit: Duration::from_secs_f64(number("fileTimeoutSeconds")?.min(86_400.0)),
            busy: number("busyBytesPerSecond")?,
        })
    }
}

fn is_inside(root: &str) -> bool {
    let parts = || root.split(['/', '\\']);
    !root.is_empty()
        && !root.starts_with(['/', '\\'])
        && !(cfg!(windows) && root.contains(':'))
        && !parts().any(|part| part == "..")
}

fn on_this_system(root: &str) -> String {
    if cfg!(windows) {
        root.replace('/', "\\")
    } else {
        root.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn order() -> Value {
        json!({
            "server": "https://x", "credential": "c", "root": "/disco", "diskName": "D", "scanRoots": ["."],
            "stateRoot": "/estado", "ffmpeg": "ffmpeg", "ffprobe": "ffprobe", "concurrency": 2, "batchSize": 50,
            "thumbnails": true, "fileTimeoutSeconds": 180, "busyBytesPerSecond": 8_388_608
        })
    }

    #[test]
    fn an_order_is_whole_or_it_is_none() {
        let good = Order::parse(&order().to_string()).unwrap();
        assert_eq!(
            (good.readers, good.batch, good.make_frames, good.repair_frames),
            (2, 50, true, false)
        );
        assert!(good.marker_id.is_none());
        for key in [
            "server",
            "credential",
            "root",
            "stateRoot",
            "ffprobe",
            "concurrency",
            "scanRoots",
        ] {
            let mut without = order();
            without.as_object_mut().unwrap().remove(key);
            assert!(Order::parse(&without.to_string()).is_err(), "{key}");
        }
        assert!(Order::parse("").is_err());
    }

    #[test]
    fn a_folder_never_leads_out_of_the_drive() {
        for (roots, fine) in [
            (json!(["Videos/2024", "Bodas"]), true),
            (json!(["../otro"]), false),
            (json!(["a/../../b"]), false),
            (json!(["/etc"]), false),
            (json!([".", 3]), false),
            (json!([""]), false),
        ] {
            let mut order = order();
            order["scanRoots"] = roots.clone();
            assert_eq!(Order::parse(&order.to_string()).is_ok(), fine, "{roots}");
        }
    }
}
