//! Native macOS menu bar, rebuilt from a frontend-serialized payload.
//!
//! The frontend owns the menu *shape* (Task 5 mirrors these types in
//! TypeScript and pushes a payload through the `sync_native_menu` command);
//! this module owns the translation into AppKit menu items. Menu clicks are
//! relayed back to the frontend as `native-menu-action` events (wired in
//! lib.rs); predefined and section ids are NOT filtered here — the JS router
//! decides what to do with each id (Task 6).
//!
//! macOS-only by construction: the module is cfg-gated at its declaration
//! site in lib.rs, and the always-compiled command wrapper there returns an
//! error on other platforms (the TS side gates on `isMacOS()` and never calls
//! the command elsewhere).

use crate::error::{GitCraftError, Result};
use tauri::menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{Manager, Wry};

/// One node of the menu tree, exactly as serialized by the frontend.
///
/// Internally tagged on `kind` with lowercase variant names (`"item"`,
/// `"predefined"`, `"separator"`); Task 5's TypeScript mirror must use the
/// same tag values and field names.
#[derive(serde::Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum NativeMenuNode {
    Item {
        id: String,
        label: String,
        enabled: bool,
        accelerator: Option<String>,
    },
    Predefined {
        id: String,
        label: String,
    },
    Separator,
}

/// One top-level menu. AppKit rule: the FIRST child of the root menu becomes
/// the bold application menu, so the payload's `app` section must come first
/// (order is preserved verbatim by `build_menu`).
#[derive(serde::Deserialize, Clone, Debug, PartialEq)]
pub struct NativeMenuSection {
    pub id: String,
    pub label: String,
    pub items: Vec<NativeMenuNode>,
}

#[derive(serde::Deserialize, Clone, Debug, PartialEq)]
pub struct NativeMenuPayload {
    pub sections: Vec<NativeMenuSection>,
}

/// The predefined ids the frontend may use — exactly these 12, case-sensitive
/// (note `hideOthers` / `showAll` camelCase and `selectall` without an
/// underscore). Kept in lockstep with Task 5's TypeScript whitelist; anything
/// outside it is rejected at build time.
pub fn is_known_predefined(id: &str) -> bool {
    matches!(
        id,
        "about"
            | "services"
            | "hide"
            | "hideOthers"
            | "showAll"
            | "quit"
            | "undo"
            | "redo"
            | "cut"
            | "copy"
            | "paste"
            | "selectall"
    )
}

fn menu_error(
    context: impl std::fmt::Display,
    err: impl std::fmt::Display,
) -> GitCraftError {
    GitCraftError::Custom(format!("{context}: {err}"))
}

/// Build one predefined item. The match arms are the only ids that reach
/// AppKit; unknown ids are an error, never a silent fallback.
fn predefined_item(
    manager: &impl Manager<Wry>,
    id: &str,
    label: &str,
) -> Result<PredefinedMenuItem<Wry>> {
    // The whitelist is the gate: an id outside it never reaches AppKit.
    if !is_known_predefined(id) {
        return Err(GitCraftError::Custom(format!(
            "unknown predefined menu id: '{id}'"
        )));
    }
    let text = Some(label);
    let item = match id {
        "about" => PredefinedMenuItem::about(manager, text, None),
        "services" => PredefinedMenuItem::services(manager, text),
        "hide" => PredefinedMenuItem::hide(manager, text),
        "hideOthers" => PredefinedMenuItem::hide_others(manager, text),
        "showAll" => PredefinedMenuItem::show_all(manager, text),
        "quit" => PredefinedMenuItem::quit(manager, text),
        "undo" => PredefinedMenuItem::undo(manager, text),
        "redo" => PredefinedMenuItem::redo(manager, text),
        "cut" => PredefinedMenuItem::cut(manager, text),
        "copy" => PredefinedMenuItem::copy(manager, text),
        "paste" => PredefinedMenuItem::paste(manager, text),
        "selectall" => PredefinedMenuItem::select_all(manager, text),
        // Unreachable behind the whitelist guard above (the 12 whitelisted
        // ids each have an arm); kept as a defensive fallback.
        other => {
            return Err(GitCraftError::Custom(format!(
                "unhandled predefined menu id: '{other}'"
            )));
        }
    };
    item.map_err(|e| menu_error(format!("predefined item '{id}'"), e))
}

/// Build one node of a section: a plain item, a predefined item, or a
/// separator.
fn build_item(
    manager: &impl Manager<Wry>,
    node: &NativeMenuNode,
) -> Result<Box<dyn IsMenuItem<Wry>>> {
    match node {
        NativeMenuNode::Item {
            id,
            label,
            enabled,
            accelerator,
        } => Ok(Box::new(
            MenuItem::with_id(
                manager,
                id.as_str(),
                label.as_str(),
                *enabled,
                accelerator.as_deref(),
            )
            .map_err(|e| menu_error(format!("menu item '{id}'"), e))?,
        )),
        NativeMenuNode::Predefined { id, label } => {
            Ok(Box::new(predefined_item(manager, id, label)?))
        }
        NativeMenuNode::Separator => Ok(Box::new(
            PredefinedMenuItem::separator(manager)
                .map_err(|e| menu_error("separator", e))?,
        )),
    }
}

/// Rebuild the whole menu bar from the payload: one submenu per section,
/// items appended in payload order, sections appended to the root in payload
/// order (the first section becomes the application menu on macOS).
pub fn build_menu(
    manager: &impl Manager<Wry>,
    payload: &NativeMenuPayload,
) -> Result<Menu<Wry>> {
    let menu = Menu::new(manager).map_err(|e| menu_error("create root menu", e))?;
    for section in &payload.sections {
        let submenu = Submenu::with_id(
            manager,
            section.id.as_str(),
            section.label.as_str(),
            true,
        )
        .map_err(|e| menu_error(format!("section '{}'", section.id), e))?;
        for node in &section.items {
            let item = build_item(manager, node)?;
            submenu
                .append(item.as_ref())
                .map_err(|e| menu_error(format!("append to section '{}'", section.id), e))?;
        }
        menu.append(&submenu)
            .map_err(|e| menu_error(format!("append section '{}'", section.id), e))?;
    }
    Ok(menu)
}

/// Install the rebuilt menu as the application-wide menu (the macOS menu
/// bar). Called by the always-compiled `sync_native_menu` command wrapper in
/// lib.rs.
pub fn sync_native_menu(
    app: tauri::AppHandle,
    payload: NativeMenuPayload,
) -> std::result::Result<(), String> {
    let menu = build_menu(&app, &payload).map_err(|e| e.to_string())?;
    app.set_menu(menu).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deserializes_full_payload_shape() {
        let json = serde_json::json!({
            "sections": [
                {
                    "id": "app",
                    "label": "GitCraft",
                    "items": [
                        { "kind": "predefined", "id": "about", "label": "About GitCraft" },
                        { "kind": "separator" },
                        {
                            "kind": "item",
                            "id": "preferences",
                            "label": "Preferences…",
                            "enabled": true,
                            "accelerator": "CmdOrCtrl+,"
                        },
                        {
                            "kind": "item",
                            "id": "homepage",
                            "label": "Homepage",
                            "enabled": false,
                            "accelerator": null
                        }
                    ]
                },
                {
                    "id": "edit",
                    "label": "Edit",
                    "items": [
                        {
                            "kind": "item",
                            "id": "cut",
                            "label": "Cut",
                            "enabled": true,
                            "accelerator": "CmdOrCtrl+X"
                        }
                    ]
                }
            ]
        });

        let payload: NativeMenuPayload =
            serde_json::from_value(json).expect("full payload shape must deserialize");

        assert_eq!(payload.sections.len(), 2);

        let app = &payload.sections[0];
        assert_eq!(app.id, "app");
        assert_eq!(app.label, "GitCraft");
        assert_eq!(app.items.len(), 4);
        assert_eq!(
            app.items[0],
            NativeMenuNode::Predefined {
                id: "about".into(),
                label: "About GitCraft".into()
            }
        );
        assert_eq!(app.items[1], NativeMenuNode::Separator);
        assert_eq!(
            app.items[2],
            NativeMenuNode::Item {
                id: "preferences".into(),
                label: "Preferences…".into(),
                enabled: true,
                accelerator: Some("CmdOrCtrl+,".into())
            }
        );
        assert_eq!(
            app.items[3],
            NativeMenuNode::Item {
                id: "homepage".into(),
                label: "Homepage".into(),
                enabled: false,
                accelerator: None
            }
        );

        let edit = &payload.sections[1];
        assert_eq!(edit.id, "edit");
        assert_eq!(edit.label, "Edit");
        assert_eq!(edit.items.len(), 1);
        assert_eq!(
            edit.items[0],
            NativeMenuNode::Item {
                id: "cut".into(),
                label: "Cut".into(),
                enabled: true,
                accelerator: Some("CmdOrCtrl+X".into())
            }
        );
    }

    #[test]
    fn rejects_unknown_predefined_id() {
        // build_menu itself needs an AppHandle, so the id whitelist that gates
        // the predefined mapping is the headless-testable surface: build_menu
        // must refuse any Predefined id outside it.
        let known = [
            "about",
            "services",
            "hide",
            "hideOthers",
            "showAll",
            "quit",
            "undo",
            "redo",
            "cut",
            "copy",
            "paste",
            "selectall",
        ];
        assert_eq!(known.len(), 12, "whitelist must hold exactly 12 ids");
        for id in known {
            assert!(is_known_predefined(id), "'{id}' must be whitelisted");
        }
        for id in ["bogus", "Hide", "select_all", ""] {
            assert!(!is_known_predefined(id), "'{id}' must NOT be whitelisted");
        }
    }
}