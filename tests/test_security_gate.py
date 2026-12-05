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
