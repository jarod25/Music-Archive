import pytest
from scripts.check_vulnerabilities import inspect


def match(severity, state):
    return {
        "vulnerability": {"id": "CVE-fixture", "severity": severity, "fix": {"state": state}},
        "artifact": {"name": "fixture-package"},
    }


def test_security_gate_blocks_critical_and_fixable_high():
    report = {"matches": [match("Critical", "won't fix"), match("High", "fixed"), match("High", "won't fix"), match("Medium", "fixed")]}
    counts, blocked, findings = inspect(report)
    assert counts == {"critical": 1, "high": 2, "medium": 1}
    assert len(findings) == 4
    assert [(row[0], row[1]) for row in blocked] == [("critical", "won't fix"), ("high", "fixed")]


@pytest.mark.parametrize("report", [{}, {"matches": None}, {"matches": [{}]}, {"matches": [match("", "fixed")]}, {"matches": [match("High", None)]}])
def test_security_gate_rejects_malformed_report(report):
    with pytest.raises(ValueError):
        inspect(report)


def test_residual_inventory_is_not_zero_risk():
    counts, blocked, _ = inspect({"matches": [match("High", "not-fixed"), match("High", "unknown")]})
    assert counts["high"] == 2
    assert blocked == []


@pytest.mark.parametrize("severity,state", [
    ("Hgh", "fixed"), ("High ", "fixed"), ("severe", "fixed"),
    ("High", "fixd"), ("High", ""), ("High", "fixed\n"), ("High", "unrecognized"),
])
def test_security_gate_rejects_unrecognized_labels(severity, state):
    with pytest.raises(ValueError):
        inspect({"matches": [match(severity, state)]})


def test_security_gate_known_enum_and_fix_versions():
    rows = [match("Unknown", "unknown"), match("Negligible", "not-fixed"), match("Low", "wont-fix"), match("Medium", "fixed"), match("High", "FIXED"), match("Critical", "unknown")]
    rows[4]["vulnerability"]["fix"]["versions"] = ["1.2.3"]
    rows[0]["vulnerability"]["fix"]["versions"] = None
    counts, blocked, findings = inspect({"matches": rows})
    assert len(counts) == 6
    assert len(blocked) == 2 and len(findings) == 6
    for invalid in ["1.2.3", {}, [None], [123], [""]]:
        row = match("High", "fixed")
        row["vulnerability"]["fix"]["versions"] = invalid
        with pytest.raises(ValueError):
            inspect({"matches": [row]})


def test_security_inventory_escapes_scanner_controlled_log_text(tmp_path, capsys):
    import json
    from scripts.check_vulnerabilities import main
    row = match("High", "not-fixed")
    row["artifact"]["name"] = "fixture\n::warning::injected"
    path = tmp_path / "report.json"
    path.write_text(json.dumps({"matches": [row]}), encoding="utf-8")
    main(path)
    lines = capsys.readouterr().out.splitlines()
    assert len(lines) == 3
    assert not any(line.startswith("::") for line in lines)
    assert "\\n::warning::injected" in lines[0]
