"""Print a visible native or WebKit accessibility object's screen coordinates."""

import argparse
import re
import sys

import pyatspi


def walk(node):
    try:
        yield node
        for child in node:
            yield from walk(child)
    except (LookupError, RuntimeError):
        # A transient GTK or WebKit object may disappear during traversal.
        return


parser = argparse.ArgumentParser()
parser.add_argument("app", help="Case-insensitive application name pattern")
parser.add_argument("name", help="Case-insensitive control name or text pattern")
parser.add_argument("role", nargs="?", default=".*")
parser.add_argument("--list", action="store_true", help="List controls for failure diagnostics")
parser.add_argument("--present", action="store_true", help="Check for an accessible object without needing its extents")
args = parser.parse_args()

for app in pyatspi.Registry.getDesktop(0):
    if not re.search(args.app, app.name, re.I):
        continue
    for node in walk(app):
        try:
            role = node.getRoleName()
            if not re.fullmatch(args.role, role):
                continue
            if not args.present and not node.getState().contains(pyatspi.STATE_SHOWING):
                continue
            label = node.name
            if not label:
                try:
                    label = node.queryText().getText(0, -1)
                except NotImplementedError:
                    continue
            if not re.search(args.name, label, re.I):
                continue
            if args.present:
                print(label)
                sys.exit(0)
            if args.list:
                print(f"{app.name}\t{role}\t{label}")
                continue
            box = node.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
            if box.width > 0 and box.height > 0 and box.x >= 0 and box.y >= 0:
                print(box.x + box.width // 2, box.y + box.height // 2)
                sys.exit(0)
        except (LookupError, RuntimeError, NotImplementedError):
            continue

sys.exit(0 if args.list else 1)
