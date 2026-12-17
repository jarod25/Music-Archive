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
    ("High", "fixd"), ("High", " "), ("High", "fixed\n"), ("High", "unrecognized"),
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


@pytest.mark.parametrize("versions", [[], None])
def test_empty_fix_state_retains_findings_and_blocks_critical(versions):
    rows = [match("Medium", ""), match("High", ""), match("Critical", "")]
    for row in rows:
        row["vulnerability"]["fix"]["versions"] = versions
    counts, blocked, findings = inspect({"matches": rows})
    assert counts == {"medium": 1, "high": 1, "critical": 1}
    assert [row[1] for row in findings] == ["unknown"] * 3
    assert blocked == [findings[2]]


@pytest.mark.parametrize("state", ["", "unknown", "not-fixed", "wont-fix", "won't fix"])
def test_explicit_fix_version_blocks_high_even_with_incomplete_state(state):
    row = match("High", state)
    row["vulnerability"]["fix"]["versions"] = ["1.2.3"]
    counts, blocked, findings = inspect({"matches": [row]})
    assert counts == {"high": 1}
    assert blocked == findings


def test_empty_fix_state_with_version_logs_and_exits(tmp_path, capsys):
    import json
    from scripts.check_vulnerabilities import main
    row = match("High", "")
    row["vulnerability"]["fix"]["versions"] = ["1.2.3"]
    path = tmp_path / "report.json"
    path.write_text(json.dumps({"matches": [row]}), encoding="utf-8")
    with pytest.raises(SystemExit) as exc:
        main(path)
    assert exc.value.code == 1
    out = capsys.readouterr().out
    assert "Fix available:" in out and "1.2.3" in out
    assert '"state": "unknown"' in out
    assert "Blocking critical or fixable high findings: 1" in out
