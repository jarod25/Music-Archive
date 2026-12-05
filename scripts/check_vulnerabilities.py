"""Fail closed on critical or fixable high container findings; retain residual inventory."""
import json
import sys
from collections import Counter


def inspect(report):
    if not isinstance(report, dict) or not isinstance(report.get("matches"), list):
        raise ValueError("Invalid Grype report: missing matches array")
    counts, blocked, findings = Counter(), [], []
    for item in report["matches"]:
        if not isinstance(item, dict):
            raise ValueError("Invalid Grype match")
        vuln, artifact = item.get("vulnerability"), item.get("artifact")
        if not isinstance(vuln, dict) or not isinstance(artifact, dict):
            raise ValueError("Invalid Grype match metadata")
        severity, identifier, name = vuln.get("severity"), vuln.get("id"), artifact.get("name")
        fix = vuln.get("fix", {})
        if not all(isinstance(s, str) and s for s in (severity, identifier, name)) or not isinstance(fix, dict):
            raise ValueError("Invalid Grype match fields")
        state = fix.get("state", "unknown")
        if not isinstance(state, str):
            raise ValueError("Invalid Grype fix state")
        severity, state = severity.lower(), state.lower()
        counts[severity] += 1
        finding = (severity, state, name, identifier)
        findings.append(finding)
        if severity == "critical" or severity == "high" and state == "fixed":
            blocked.append(finding)
    return counts, blocked, findings


def main(path):
    with open(path, encoding="utf-8") as file:
        report = json.load(file)
    counts, blocked, findings = inspect(report)
    for match in report["matches"]:
        vulnerability = match["vulnerability"]
        artifact = match["artifact"]
        if vulnerability["severity"].lower() in ("critical", "high") and vulnerability.get("fix", {}).get("state", "").lower() == "fixed":
            print("Fix available:", json.dumps({"package": artifact["name"], "installed": artifact.get("version"), "cve": vulnerability["id"], "fixed_versions": vulnerability.get("fix", {}).get("versions", [])}, ensure_ascii=True))
    for severity, state, name, identifier in findings:
        if severity in ("critical", "high"):
            print(f"{severity} {state} {name} {identifier}")
    print("Container vulnerability counts:", dict(sorted(counts.items())))
    print("Blocking critical or fixable high findings:", len(blocked))
    if blocked:
        raise SystemExit(1)


if __name__ == "__main__":
    main(sys.argv[1])
