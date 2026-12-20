#![windows_subsystem = "windows"]
fn main() {
    #[cfg(not(feature = "launcher"))]
    if let Err(e) = meerkat_startup_consent::run() {
        std::process::exit(e as i32);
    }
}
