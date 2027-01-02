//! Icon and version of the Windows program.

fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_WINDOWS").is_err() {
        return;
    }
    let mut resource = winresource::WindowsResource::new();
    resource
        .set_icon("../../agent-windows/build/icon.ico")
        .set("ProductName", "VideoCAT Companion")
        .set("FileDescription", "VideoCAT Companion: motor de escaneo");
    if let Err(error) = resource.compile() {
        panic!("the program's resources could not be built: {error}");
    }
}
