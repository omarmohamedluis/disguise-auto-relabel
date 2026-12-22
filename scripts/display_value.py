lambda v: v.description if hasattr(v, 'description') else v.toString() if hasattr(v, 'toString') else v
