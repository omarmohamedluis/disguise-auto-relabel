lambda f, t: (f.sequence.evalResource(t) if hasattr(f.sequence, 'evalResource') else f.eval(t, 0))
