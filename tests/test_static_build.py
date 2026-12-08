import pytest

from scripts.build_static import validate_local_imports


def test_static_build_requires_local_imports(tmp_path):
    (tmp_path / "entry.js").write_text('import {value} from "./missing.js";\n', encoding="utf-8")
    with pytest.raises(ValueError, match="entry.js -> ./missing.js"):
        validate_local_imports(tmp_path)
    (tmp_path / "missing.js").write_text("export const value = 1;\n", encoding="utf-8")
    validate_local_imports(tmp_path)
    (tmp_path / "entry.js").write_text("import './absent.js';\n", encoding="utf-8")
    with pytest.raises(ValueError, match="absent.js"):
        validate_local_imports(tmp_path)
    (tmp_path / "entry.js").write_text('export {value} from "./missing.js";\n', encoding="utf-8")
    validate_local_imports(tmp_path)
