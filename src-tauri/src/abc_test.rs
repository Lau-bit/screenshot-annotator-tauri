//! The app's side of the ABC menu (aikoodaus\abc-menu), the window that has the letters of a
//! running ABC test. In an app only while a test runs there.
//!
//! THE SOURCE OF THIS FILE IS app-styles/src/abc_test.rs; `node sync.mjs` there writes the
//! copies. abc-test.js is the other half. How to start and end a test: README.md there.
//!
//! Wiring, in lib.rs:
//!     mod abc_test;
//!     .plugin(abc_test::init())
//! The page must be allowed to send events (`core:default` is enough).
//!
//! Two files in %APPDATA%\com.slaur.app-styles\abc carry a test:
//!     running\<test>@<app>.json   this app says which candidates it has
//!     picks\<id>.json             the menu says which one is on, pointed at or to be played

use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{Mutex, OnceLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{
    plugin::{Builder, TauriPlugin},
    Listener, Manager, Runtime,
};

const APP: &str = env!("CARGO_PKG_NAME");
const MENU: &str = r"D:\Users\slaur\Documents\aikoodaus\abc-menu\src-tauri\target\release\abc-menu.exe";

/// The name the user knows the app by.
static NAME: OnceLock<String> = OnceLock::new();
/// The tests of this app, each with the pick its page was last told about: `None` before it was
/// told anything, `Some(None)` when there was no pick yet.
type Watched = BTreeMap<String, Option<Option<SystemTime>>>;
static WATCHED: Mutex<Watched> = Mutex::new(BTreeMap::new());

/// `ABC_FOLDER` gives a test run a folder of its own.
fn folder() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("ABC_FOLDER") {
        return Some(path.into());
    }
    Some(PathBuf::from(std::env::var_os("APPDATA")?).join("com.slaur.app-styles").join("abc"))
}

/// Ids become file names.
fn is_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 60
        && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn read(path: &Path) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

fn write(path: &Path, value: &Value) -> Option<()> {
    fs::create_dir_all(path.parent()?).ok()?;
    let draft = path.with_extension(format!("{}.tmp", std::process::id()));
    fs::write(&draft, value.to_string()).ok()?;
    fs::rename(&draft, path).ok()
}

/// The page named a test: `{ id, test, round, title, options, ... , open }`. Kept beside the
/// others for the menu, with when this round began.
fn say(folder: &Path, test: Value) -> Option<String> {
    let id = test["id"].as_str().filter(|id| is_id(id))?.to_string();
    let name = test["test"].as_str().filter(|name| is_id(name))?;
    let path = folder.join("running").join(format!("{name}@{APP}.json"));
    let since = read(&path)
        .filter(|before| before["id"] == test["id"])
        .and_then(|before| before["since"].as_u64())
        .unwrap_or_else(|| {
            SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |now| now.as_millis() as u64)
        });
    let mut said = test.clone();
    let about = said.as_object_mut()?;
    about.remove("open");
    about.insert("app".into(), json!(APP));
    about.insert("name".into(), json!(NAME.get().map_or(APP, String::as_str)));
    about.insert("exe".into(), json!(std::env::current_exe().ok()?.to_string_lossy()));
    about.insert("since".into(), json!(since));
    write(&path, &said)?;
    Some(id)
}

/// Opens the menu beside this app. One that is open already stays as it is.
fn open_menu(folder: &Path) {
    let known = read(&folder.join("menu.json")).and_then(|menu| menu["exe"].as_str().map(PathBuf::from));
    let Some(exe) = known.into_iter().chain([PathBuf::from(MENU)]).find(|exe| exe.exists()) else { return };
    // This app's debug port, if it was given one, is not the menu's.
    let _ = Command::new(exe).args(["--beside", APP]).env_remove("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").spawn();
}

/// What the pages are to be told now: every watched test whose pick has changed. A page that has
/// just loaded is told even if there is no pick, so that it knows the first click for one.
fn news(folder: &Path, watched: &mut Watched) -> Vec<String> {
    let mut scripts = Vec::new();
    for (id, told) in watched {
        let path = folder.join("picks").join(format!("{id}.json"));
        let changed = fs::metadata(&path).and_then(|about| about.modified()).ok();
        if *told == Some(changed) {
            continue;
        }
        *told = Some(changed);
        let pick = read(&path).unwrap_or_else(|| json!({}));
        scripts.push(format!("window.abcPick&&window.abcPick({},{pick})", json!(id)));
    }
    scripts
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("abc-test")
        .js_init_script("window.__ABC_MENU__=true;".to_string())
        .setup(|app, _| {
            let Some(folder) = folder() else { return Ok(()) };
            let _ = NAME.set(app.config().product_name.clone().unwrap_or_else(|| APP.into()));
            let here = folder.clone();
            app.listen_any("abc-say", move |event| {
                let Ok(test) = serde_json::from_str::<Value>(event.payload()) else { return };
                let open = test["open"] == true;
                if let Some(id) = say(&here, test) {
                    if let Ok(mut watched) = WATCHED.lock() {
                        watched.insert(id, None);
                    }
                    if open {
                        open_menu(&here);
                    }
                }
            });
            // As in shared_style.rs: the thread only borrows a handle that was cloned here, on
            // the main thread, and every window is told on the main thread.
            let app: &'static tauri::AppHandle<R> = Box::leak(Box::new(app.clone()));
            std::thread::spawn(move || {
                let menu = folder.join("open");
                loop {
                    // Quick only while the menu is on screen: a letter has to answer the pointer.
                    std::thread::sleep(Duration::from_millis(if menu.exists() { 30 } else { 400 }));
                    let scripts = match WATCHED.lock() {
                        Ok(mut watched) if !watched.is_empty() => news(&folder, &mut watched),
                        _ => continue,
                    };
                    if scripts.is_empty() {
                        continue;
                    }
                    let _ = app.run_on_main_thread(move || {
                        for window in app.webview_windows().values() {
                            for script in &scripts {
                                let _ = window.eval(script);
                            }
                        }
                    });
                }
            });
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_test_is_kept_for_the_menu_and_its_picks_are_told_once() {
        let folder = std::env::temp_dir().join(format!("abc-test-{}", std::process::id()));
        let test = |id: &str| json!({ "id": id, "test": "tail", "round": 1, "title": "Tail", "options": [], "open": true });
        assert_eq!(say(&folder, test("tail-1")).as_deref(), Some("tail-1"));
        let path = folder.join("running").join(format!("tail@{APP}.json"));
        let first = read(&path).unwrap();
        assert_eq!((&first["app"], &first["open"]), (&json!(APP), &Value::Null));

        // The same round again keeps when it began; the next one takes the file over.
        let mut older = first.clone();
        older["since"] = json!(5);
        write(&path, &older).unwrap();
        say(&folder, test("tail-1"));
        assert_eq!(read(&path).unwrap()["since"], 5);
        say(&folder, test("tail-2"));
        assert_ne!(read(&path).unwrap()["since"], 5);
        assert_eq!(fs::read_dir(folder.join("running")).unwrap().count(), 1);

        for bad in ["", "..", "a/b", "Tail"] {
            assert!(say(&folder, test(bad)).is_none(), "{bad}");
        }

        let mut watched = Watched::from([("tail-2".to_string(), None)]);
        assert_eq!(news(&folder, &mut watched), [r#"window.abcPick&&window.abcPick("tail-2",{})"#]);
        assert!(news(&folder, &mut watched).is_empty());
        write(&folder.join("picks").join("tail-2.json"), &json!({ "chosen": "short" })).unwrap();
        assert_eq!(news(&folder, &mut watched), [r#"window.abcPick&&window.abcPick("tail-2",{"chosen":"short"})"#]);
        assert!(news(&folder, &mut watched).is_empty());
        let _ = fs::remove_dir_all(folder);
    }
}
