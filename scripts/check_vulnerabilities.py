"""Fail closed on critical or fixable high container findings; retain residual inventory."""
import json
import sys
from collections import Counter


SEVERITIES = frozenset(("unknown", "negligible", "low", "medium", "high", "critical"))
# Keep the legacy spelling accepted by existing inventory fixtures.
FIX_STATES = frozenset(("unknown", "fixed", "not-fixed", "wont-fix", "won't fix"))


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
        severity, state = severity.lower(), state.lower() or "unknown"
        # Grype may emit an empty string when the fix state is unavailable.
        if severity not in SEVERITIES:
            raise ValueError("Unrecognized Grype severity")
        if state not in FIX_STATES:
            raise ValueError("Unrecognized Grype fix state")
        versions = fix.get("versions", [])
        # Grype may serialize an absent list as null. Other shapes are invalid.
        if versions is not None and (not isinstance(versions, list) or not all(isinstance(v, str) and v for v in versions)):
            raise ValueError("Invalid Grype fix versions")
        counts[severity] += 1
        finding = (severity, state, name, identifier)
        findings.append(finding)
        if severity == "critical" or (severity == "high" and (state == "fixed" or versions)):
            # An explicit fix version is evidence even if the state is unknown.
            blocked.append(finding)
    return counts, blocked, findings


def main(path):
    with open(path, encoding="utf-8") as file:
        report = json.load(file)
    counts, blocked, findings = inspect(report)
    for match in report["matches"]:
        vulnerability = match["vulnerability"]
        artifact = match["artifact"]
        fix = vulnerability.get("fix", {})
        if vulnerability["severity"].lower() in ("critical", "high") and (fix.get("state", "").lower() == "fixed" or fix.get("versions")):
            print("Fix available:", json.dumps({"package": artifact["name"], "installed": artifact.get("version"), "cve": vulnerability["id"], "fixed_versions": vulnerability.get("fix", {}).get("versions", [])}, ensure_ascii=True))
    for severity, state, name, identifier in findings:
        if severity in ("critical", "high"):
            # Scanner-controlled metadata must remain on one log line.
            print("Finding:", json.dumps({"severity": severity, "state": state, "package": name, "id": identifier}, ensure_ascii=True))
    print("Container vulnerability counts:", dict(sorted(counts.items())))
    print("Blocking critical or fixable high findings:", len(blocked))
    if blocked:
        raise SystemExit(1)


if __name__ == "__main__":
    main(sys.argv[1])
