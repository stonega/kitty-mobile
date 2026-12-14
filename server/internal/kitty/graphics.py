"""Report placements in the matched pane without starting a kitten UI."""

import json
from kittens.tui.handler import result_handler


def main(args):
    pass


@result_handler(no_ui=True)
def handle_result(args, result, target_window_id, boss):
    window = boss.window_id_map[target_window_id]
    screen = window.screen
    if not screen.grman.image_count or not window.is_visible_in_layout:
        return ''
    tab = window.tabref()
    if tab is None or tab.tab_manager_ref().active_tab is not tab:
        return ''

    # The destination uses OpenGL coordinates. Keep the placement and source
    # in the response too, so replacing a picture in place invalidates the crop.
    layers = screen.update_graphics_layers()
    if len(layers) > 1024:
        return ''
    if not layers and '\U0010eeee' not in window.as_text():
        return ''
    return json.dumps(dict(cols=screen.columns, rows=screen.lines, layers=layers))
