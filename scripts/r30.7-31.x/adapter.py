# D3State.track moved to GuiSystem in r30.8.
def _current_track():
    try:
        return state.track
    except AttributeError:
        return guisystem.track


def _module_type(layer):
    module = layer.module
    return type(module) if module is not None else None
