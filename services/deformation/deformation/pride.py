"""PRIDE PPP-AR 3 (Wuhan University, GPL-3.0), run as an external program: one static 24-hour solution per day.

The engine writes a configuration from the installation's template, links the day's products and broadcast
navigation into a fresh work directory, runs pdp3 offline (it never downloads: every input comes from the product
mirror) and reads the position, residual and ambiguity-constraint files it leaves.
"""

from __future__ import annotations

import os
import re
import shutil
import signal
import subprocess
import tempfile
from dataclasses import dataclass
from datetime import date
from pathlib import Path

from .products import KINDS, TABLES, ProductSet

__all__ = [
    "PrideEngine",
    "PrideError",
    "PrideResult",
    "antex_name",
    "fix_rate",
    "parse_constraints",
    "parse_pos",
    "parse_residuals",
]

BINARIES = ("pdp3", "spp", "tedit", "lsq", "redig", "arsig", "get_ctrl", "sp3orb", "otl", "mhm")
INSTALLED = ("config_template", "file_name", "leap.sec", "sat_parameters", "oceanload", "orography_ell", "gpt3_1.grd")


class PrideError(Exception):
    """PRIDE PPP-AR could not solve the day; the message ends with the tail of its output."""


@dataclass
class PrideResult:
    """One day's static solution."""

    xyz: tuple[float, float, float]  # m, ECEF (IGS20)
    cov: list[list[float]]  # 3x3, m², ECEF
    fix_rate: float  # narrow-lane fixed over all single-difference ambiguities, 0-1
    rms_mm: float  # RMS of the ionosphere-free phase residuals
    satellites: int
    epochs: int  # epochs with at least one phase residual
    engine_version: str
    antex: str = ""  # the ANTEX file applied; differs from the one the products name when that one was missing


@dataclass
class PosSolution:
    """The coordinates line of a pos_ file."""

    name: str
    mjd: float
    xyz: tuple[float, float, float]
    cov: list[list[float]]
    sig0: float
    nobs: int


@dataclass
class Residuals:
    """Summary of a res_ file."""

    rms_mm: float
    satellites: int
    epochs: int


def _body(text: str) -> list[str]:
    lines = text.splitlines()
    end = next((i for i, ln in enumerate(lines) if ln[60:].strip() == "END OF HEADER"), -1)
    return lines[end + 1 :]


def parse_pos(text: str) -> PosSolution:
    """The static position from a pos_ file: XYZ and their covariance (sig0² times the cofactors)."""
    for ln in _body(text):
        if not ln.strip() or ln.startswith("*"):
            continue
        f = ln.split()
        if len(f) < 12:
            continue
        try:
            x, y, z = (float(v) for v in f[2:5])
            qxx, qyy, qzz, qxy, qxz, qyz, sig0 = (float(v.replace("D", "E")) for v in f[5:12])
            nobs = int(f[12]) if len(f) > 12 else 0
        except ValueError as e:
            raise PrideError(f"unreadable position line: {ln.strip()[:120]}") from e
        s2 = sig0 * sig0
        cov = [[qxx * s2, qxy * s2, qxz * s2], [qxy * s2, qyy * s2, qyz * s2], [qxz * s2, qyz * s2, qzz * s2]]
        return PosSolution(name=f[0], mjd=float(f[1]), xyz=(x, y, z), cov=cov, sig0=sig0, nobs=nobs)
    raise PrideError("no position in the pos file")


def parse_residuals(text: str) -> Residuals:
    """Phase residual RMS (mm), satellites with residuals and epochs with residuals, from a res_ file."""
    sats: set[str] = set()
    epochs = 0
    in_epoch = False
    ss = 0.0
    n = 0
    for ln in _body(text):
        if ln.startswith("TIM"):
            in_epoch = False
            continue
        f = ln.split()
        if len(f) < 3 or not re.fullmatch(r"[GRECJ]\d\d", f[0]):
            continue
        try:
            phase = float(f[1])
        except ValueError:
            continue
        if not in_epoch:
            epochs += 1
            in_epoch = True
        sats.add(f[0])
        ss += phase * phase
        n += 1
    rms = (ss / n) ** 0.5 * 1000 if n else 0.0
    return Residuals(rms_mm=rms, satellites=len(sats), epochs=epochs)


def parse_constraints(text: str) -> dict[str, tuple[int, int, int]]:
    """Per system, single-difference ambiguities: total, wide-lane fixed, narrow-lane fixed (a cst_ file header)."""
    out: dict[str, tuple[int, int, int]] = {}
    for ln in text.splitlines():
        label = ln[60:].strip()
        if label == "END OF HEADER":
            break
        if label.endswith("AMB FIXING (T/W/N)") and not label.startswith("IND"):
            try:
                t, w, nl = (int(v) for v in ln[:18].split())
            except ValueError:
                continue
            out[label.split()[0]] = (t, w, nl)
    return out


def fix_rate(constraints: dict[str, tuple[int, int, int]]) -> float:
    """Narrow-lane fixed over all single-difference ambiguities; 0 without ambiguity resolution."""
    total = sum(t for t, _, _ in constraints.values())
    fixed = sum(nl for _, _, nl in constraints.values())
    return fixed / total if total else 0.0


def antex_name(clock_header: str) -> str | None:
    """The ANTEX file a clock product was made with, as pdp3 spells it (igs20_2438.atx), from SYS / PCVS APPLIED."""
    for ln in clock_header.splitlines():
        if ln[60:].strip() == "SYS / PCVS APPLIED":
            name = ln[20:34].strip().lower().replace("r3", "R3")
            if name:
                return name if name.endswith(".atx") else f"{name}.atx"
        if ln[60:].strip() == "END OF HEADER":
            break
    return None


def _atx_week(name: str) -> int:
    m = re.fullmatch(r"igs\d\d_(\d{4})\.atx", name)
    return int(m.group(1)) if m else -1


def _tail(text: str, lines: int = 25) -> str:
    clean = re.sub(r"\x1b\[[0-9;]*m", "", text)
    return "\n".join(clean.strip().splitlines()[-lines:])


def _set(config: str, key: str, value: str) -> str:
    pattern = re.compile(rf"^({re.escape(key)}\s*=).*$", re.MULTILINE)
    if not pattern.search(config):
        raise PrideError(f"configuration template has no '{key}' line")
    return pattern.sub(lambda m: f"{m.group(1)} {value}", config, count=1)


class PrideEngine:
    """Runs PRIDE PPP-AR's pdp3 from bin_dir (or PATH) with the tables in table_dir."""

    def __init__(
        self,
        bin_dir: Path | None,
        table_dir: Path | None,
        work_root: Path,
        timeout_s: float = 1800,
        antex_dir: Path | None = None,
    ) -> None:
        self.bin_dir = bin_dir
        self.table_dir = table_dir
        self.work_root = work_root
        self.timeout_s = timeout_s
        self.antex_dir = antex_dir

    def _which(self, name: str) -> str | None:
        if self.bin_dir is not None:
            p = self.bin_dir / name
            return str(p) if p.is_file() and os.access(p, os.X_OK) else None
        return shutil.which(name)

    def available(self) -> bool:
        """The programs and tables are installed."""
        if any(self._which(b) is None for b in BINARIES):
            return False
        return self.table_dir is not None and all((self.table_dir / t).is_file() for t in INSTALLED)

    def version(self) -> str:
        """The installed pdp3's version, such as 3.2.13."""
        exe = self._which("pdp3")
        if exe is None:
            return "unknown"
        m = re.search(r'^readonly VERSION_NUM="([^"]+)"', Path(exe).read_text(errors="replace"), re.MULTILINE)
        return m.group(1) if m else "unknown"

    def _offline_pdp3(self, into: Path) -> Path:
        exe = self._which("pdp3")
        if exe is None:
            raise PrideError("pdp3 not found")
        text = Path(exe).read_text(errors="replace")
        text, n = re.subn(r"^readonly OFFLINE=\w+", "readonly OFFLINE=YES", text, count=1, flags=re.MULTILINE)
        if n != 1:
            raise PrideError("pdp3 has no OFFLINE switch; unsupported version")
        into.mkdir(parents=True, exist_ok=True)
        dst = into / "pdp3"
        dst.write_text(text)
        dst.chmod(0o755)
        return dst

    def _tables(self, into: Path, clocks: Path, fresh: dict[str, Path]) -> str:
        """A table directory of links to the installed tables, the mirror's current ones (fresh) in their place,
        and the ANTEX the clock product names.

        When that ANTEX is neither installed nor in antex_dir, the nearest IGS ANTEX of the same frame stands in
        under its name (satellite and receiver calibrations change little between weekly releases).
        """
        assert self.table_dir is not None
        into.mkdir()
        for f in self.table_dir.iterdir():
            (into / f.name).symlink_to(f.resolve())
        for name, path in fresh.items():
            (into / name).unlink(missing_ok=True)
            (into / name).symlink_to(path.resolve())
        with clocks.open(errors="replace") as fh:
            head = "".join(next(fh, "") for _ in range(200))
        want = antex_name(head)
        if want is None:
            return ""
        dirs = [d for d in (self.antex_dir, self.table_dir) if d is not None and d.is_dir()]
        for d in dirs:
            if (d / want).is_file():
                (into / want).unlink(missing_ok=True)
                (into / want).symlink_to((d / want).resolve())
                return want
        prefix = want.split("_", 1)[0]
        have = [f for d in dirs for f in d.glob(f"{prefix}_*.atx") if _atx_week(f.name) >= 0]
        if not have:
            raise PrideError(f"ANTEX {want} (named by the clock product) is not installed")
        best = min(have, key=lambda f: (abs(_atx_week(f.name) - _atx_week(want)), -_atx_week(f.name)))
        (into / want).symlink_to(best.resolve())
        return best.name

    def _config(self, product_dir: Path, table_dir: Path, products: ProductSet) -> str:
        assert self.table_dir is not None
        cfg = (self.table_dir / "config_template").read_text()
        for key, value in (
            ("Interval", "30"),
            ("Table directory", f"{table_dir}/"),
            ("Product directory", f"{product_dir}/"),
            ("Satellite orbit", products.files["orbits"].name),
            ("Satellite clock", products.files["clocks"].name),
            ("ERP", products.files["erp"].name),
            ("Quaternions", products.files["attitude"].name),
            ("Code/phase bias", products.files["biases"].name),
        ):
            cfg = _set(cfg, key, value)
        return cfg

    def solve(
        self,
        station: str,
        day: date,
        obs: bytes,
        products: ProductSet,
        approx_xyz: tuple[float, float, float] | None = None,
    ) -> PrideResult:
        """Solve one day in static mode (24 h, 30 s, GPS, Galileo and BeiDou, ambiguities fixed)."""
        if not self.available():
            raise PrideError("PRIDE PPP-AR is not installed (programs or tables missing)")
        missing = [k for k in ("orbits", "clocks", "biases", "erp", "attitude", "nav") if k not in products.files]
        if missing:
            raise PrideError(f"products missing: {', '.join(missing)}")
        site = station[:4].upper().ljust(4, "X")
        y, doy = day.year, day.timetuple().tm_yday
        self.work_root.mkdir(parents=True, exist_ok=True)
        work = Path(tempfile.mkdtemp(prefix=f"{site}-{y}{doy:03d}-{products.tier}-", dir=self.work_root))
        try:
            pdp3 = self._offline_pdp3(work / "engine")
            product_dir = work / "product"
            product_dir.mkdir()
            for kind, path in products.files.items():
                if kind in KINDS:
                    (product_dir / path.name).symlink_to(path.resolve())
            rinex_dir = work / "rinex"
            rinex_dir.mkdir()
            obs_path = rinex_dir / f"{site.lower()}{doy:03d}0.{y % 100:02d}o"
            obs_path.write_bytes(obs)
            if approx_xyz is not None:
                _set_approx(obs_path, approx_xyz)
            (rinex_dir / f"brdm{doy:03d}0.{y % 100:02d}p").symlink_to(products.files["nav"].resolve())
            fresh = {k: p for k, p in products.files.items() if k in TABLES}
            antex = self._tables(work / "table", products.files["clocks"], fresh)
            cfg = work / "config"
            cfg.write_text(self._config(product_dir, work / "table", products))
            ymd = f"{y}/{day.month:02d}/{day.day:02d}"
            # A static daily solution: GPS, Galileo and BeiDou-3 (the products' AR-capable systems), 30 s.
            cmd = [str(pdp3), "-cfg", str(cfg), "-m", "S", "-sys", "GE3", "-i", "30", "-n", site]
            cmd += ["-s", ymd, "00:00:00", "-e", ymd, "23:59:30", str(obs_path)]
            dirs = (str(pdp3.parent), str(self.bin_dir or ""), os.environ.get("PATH", ""))
            env = {**os.environ, "PATH": os.pathsep.join(d for d in dirs if d), "LC_ALL": "C"}
            output = self._run(cmd, work, env)
            out_dir = work / str(y) / f"{doy:03d}"
            tag = f"{y}{doy:03d}_{site.lower()}"
            pos_file = out_dir / f"pos_{tag}"
            if not pos_file.is_file():
                raise PrideError(f"no position for {station} on {day}:\n{_tail(output)}")
            pos = parse_pos(pos_file.read_text(errors="replace"))
            res_file = out_dir / f"res_{tag}"
            res = parse_residuals(res_file.read_text(errors="replace")) if res_file.is_file() else Residuals(0.0, 0, 0)
            cst_file = out_dir / f"cst_{tag}"
            rate = fix_rate(parse_constraints(cst_file.read_text(errors="replace"))) if cst_file.is_file() else 0.0
            return PrideResult(
                xyz=pos.xyz,
                cov=pos.cov,
                fix_rate=rate,
                rms_mm=res.rms_mm,
                satellites=res.satellites,
                epochs=res.epochs,
                engine_version=self.version(),
                antex=antex,
            )
        finally:
            shutil.rmtree(work, ignore_errors=True)

    def _run(self, cmd: list[str], cwd: Path, env: dict[str, str]) -> str:
        with subprocess.Popen(
            cmd, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True
        ) as proc:
            try:
                out, _ = proc.communicate(timeout=self.timeout_s)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                out, _ = proc.communicate()
                text = out.decode(errors="replace")
                raise PrideError(f"PRIDE PPP-AR timed out after {self.timeout_s:.0f} s:\n{_tail(text)}") from None
        text = out.decode(errors="replace")
        if proc.returncode != 0:
            raise PrideError(f"pdp3 exited with {proc.returncode}:\n{_tail(text)}")
        return text


def _set_approx(obs_path: Path, xyz: tuple[float, float, float]) -> None:
    """Writes the a priori position into the header, for a receiver that leaves it empty."""
    lines = obs_path.read_bytes().decode("latin-1").split("\n")
    for i, ln in enumerate(lines):
        label = ln[60:].strip()
        if label == "APPROX POSITION XYZ":
            try:
                if any(float(ln[k : k + 14]) for k in (0, 14, 28)):
                    return
            except ValueError:
                pass
            lines[i] = f"{xyz[0]:14.4f}{xyz[1]:14.4f}{xyz[2]:14.4f}".ljust(60) + "APPROX POSITION XYZ"
            break
        if label == "END OF HEADER":
            lines.insert(i, f"{xyz[0]:14.4f}{xyz[1]:14.4f}{xyz[2]:14.4f}".ljust(60) + "APPROX POSITION XYZ")
            break
    obs_path.write_bytes("\n".join(lines).encode("latin-1"))
