"""Drive the real desktop controller with synthetic pixels for browser acceptance."""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from PIL import Image
from standalone_desktop.contract import DesktopError
from standalone_desktop.session import DesktopController


class FixtureCapture:
    def available(self):
        pass

    def displays(self):
        return [{"id": "display-a", "x": 0, "y": 0, "width": 3840, "height": 2160, "primary": True}], "fixture-layout"

    def cursor(self):
        return {"visible": False}

    def capture(self, _rect, size):
        image = Image.new("RGB", size, (36, 190, 53))
        image.paste((201, 45, 39), (0, 0, size[0] // 2, size[1] // 2))
        return image

    def reset(self):
        pass


def main():
    desktop = DesktopController(FixtureCapture(), watchdog=False)
    try:
        for line in sys.stdin:
            request = json.loads(line)
            try:
                result = desktop.handle(request["operation"], request["args"], request["actor"], request["session_id"])
                reply = {"result": result}
            except DesktopError as exc:
                reply = {"error": exc.code, "status": exc.status}
            print(json.dumps({"id": request["id"], **reply}), flush=True)
    finally:
        desktop.close()


if __name__ == "__main__":
    main()
