"""Tools > Import from Scenographist. Not yet opened in Unreal."""
import unreal

from scenographist_core import Refused

from . import session

current = {}


def _say(text, kind=unreal.AppMsgType.OK):
    return unreal.EditorDialog.show_message("Scenographist", text, kind)


@unreal.uclass()
class ScenographistOptions(unreal.Object):
    pack = unreal.uproperty(unreal.FilePath, meta=dict(DisplayName="Engine pack (.zip)", FilePathFilter="zip"))
    receipt = unreal.uproperty(unreal.FilePath, meta=dict(DisplayName="Its receipt (.json)", FilePathFilter="json"))
    keep_mine = unreal.uproperty(bool, meta=dict(DisplayName="Where both changed, keep what is here"))
    remove_gone = unreal.uproperty(bool, meta=dict(DisplayName="Delete objects that left the take and were not changed here"))


def import_pack():
    options = unreal.new_object(ScenographistOptions)
    if not unreal.EditorDialog.show_object_details_view("Scenographist", "Choose an engine pack and its receipt", options):
        return
    try:
        run = session.open_pack(options.pack.file_path, options.receipt.file_path)
        held = [r["id"] for r in run.rows() if r["action"] == "conflict" and r["reason"] in ("changed_on_both_sides", "deleted_here")]
        gone = [r["id"] for r in run.rows() if r["action"] == "removed_upstream" and r["reason"] != "edited_here"]
        ask = run.plan["status"] in ("older", "same_revision_differs")
        warning = "\nThis is not newer than what is here." if ask else ""
        if _say(f"{run.report()}{warning}\n\nImport?", unreal.AppMsgType.YES_NO) != unreal.AppReturnType.YES:
            return
        run.apply(dict.fromkeys(held, "mine") if options.keep_mine else {}, gone if options.remove_gone else (), ask)
        _say(f"Done.\n{run.report()}")
    except Refused as refused:
        _say(str(refused))


def register():
    menus = unreal.ToolMenus.get()
    menu = menus.extend_menu("LevelEditor.MainMenu.Tools")
    entry = unreal.ToolMenuEntry(name="ScenographistImport", type=unreal.MultiBlockType.MENU_ENTRY)
    entry.set_label("Import from Scenographist")
    entry.set_string_command(unreal.ToolMenuStringCommandType.PYTHON, "", "from scenographist_unreal import menu; menu.import_pack()")
    menu.add_section("Scenographist", "Scenographist")
    menu.add_menu_entry("Scenographist", entry)
    menus.refresh_all_widgets()
