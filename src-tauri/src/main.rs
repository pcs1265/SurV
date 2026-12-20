#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{webview::NewWindowResponse, Url, WebviewWindowBuilder};

fn local_navigation(url: &Url) -> bool {
    let packaged = match (url.scheme(), url.host_str()) {
        ("http" | "https", Some("tauri.localhost")) => url.port().is_none(),
        ("tauri", Some("localhost")) => url.port().is_none(),
        _ => false,
    };
    packaged
        || (cfg!(dev) && url.scheme() == "http"
            && url.host_str() == Some("127.0.0.1") && url.port() == Some(5173))
}

fn reference_url(url: &Url) -> bool {
    url.scheme() == "https" && url.host_str() == Some("vizier.cfa.harvard.edu")
        && url.port().is_none() && url.username().is_empty() && url.password().is_none()
        && url.path() == "/viz-bin/VizieR"
        && matches!(url.query(), Some("-source=I/311/hip2" | "-source=J/ApJ/885/131/table1"))
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let config = app.config().app.windows.iter().find(|window| window.label == "main")
                .expect("missing SurV window configuration");
            WebviewWindowBuilder::from_config(app, config)?
                .on_navigation(local_navigation)
                .on_new_window(|url, _| {
                    if reference_url(&url) {
                        if let Err(error) = tauri_plugin_opener::open_url(url.as_str(), None::<&str>) {
                            eprintln!("Unable to open catalog reference: {error}");
                        }
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run SurV");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_app_origins() {
        for url in ["http://tauri.localhost/", "https://tauri.localhost/#galaxy", "tauri://localhost/index.html"] {
            assert!(local_navigation(&url.parse().unwrap()));
        }
        for url in ["https://example.org/", "https://tauri.localhost.example.org/", "http://tauri.localhost:8080/", "file:///C:/Windows/", "https://127.0.0.1:5173/"] {
            assert!(!local_navigation(&url.parse().unwrap()));
        }
    }
    #[test]
    fn external_catalog_allowlist() {
        for url in ["https://vizier.cfa.harvard.edu/viz-bin/VizieR?-source=I/311/hip2", "https://vizier.cfa.harvard.edu/viz-bin/VizieR?-source=J/ApJ/885/131/table1"] {
            assert!(reference_url(&url.parse().unwrap()));
        }
        for url in ["http://vizier.cfa.harvard.edu/viz-bin/VizieR?-source=I/311/hip2", "https://vizier.cfa.harvard.edu.evil.example/viz-bin/VizieR?-source=I/311/hip2", "https://vizier.cfa.harvard.edu/viz-bin/VizieR?-source=other", "https://example.org/"] {
            assert!(!reference_url(&url.parse().unwrap()));
        }
    }
}
