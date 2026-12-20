"""Tests for Lightener-style brightness curve mapping (no Home Assistant import)."""

from __future__ import annotations

import importlib.util
from pathlib import Path

_PATH = Path(__file__).resolve().parents[1] / "custom_components/adaptive_lighting/brightness_curves.py"
_SPEC = importlib.util.spec_from_file_location("al_brightness_curves", _PATH)
assert _SPEC and _SPEC.loader
_MOD = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(_MOD)

BrightnessCurve = _MOD.BrightnessCurve
BrightnessCurveSet = _MOD.BrightnessCurveSet
ColorTempCurve = _MOD.ColorTempCurve
ColorTempCurveSet = _MOD.ColorTempCurveSet
binary_config_from_threshold = _MOD.binary_config_from_threshold
normalize_color_temp_config = _MOD.normalize_color_temp_config
normalize_curve_config = _MOD.normalize_curve_config
prepare_brightness_config = _MOD.prepare_brightness_config
threshold_from_config = _MOD.threshold_from_config


def test_identity_curve_maps_one_to_one() -> None:
    curve = BrightnessCurve({"100": 100})
    assert curve.translate(0) == 0
    assert curve.translate(128) == 128
    assert curve.translate(255) == 255


def test_late_starter_stays_off_then_ramps() -> None:
    curve = BrightnessCurve({"60": 0, "100": 100})
    assert curve.translate(153) == 0
    assert curve.translate(255) == 255
    mid = round(153 + (255 - 153) / 2)
    assert 100 < curve.translate(mid) < 200


def test_normalize_drops_invalid_points() -> None:
    cleaned = normalize_curve_config({"0": 10, "50": 80, "101": 5, "x": "y"})
    assert cleaned == {"50": 80}


def test_curve_set_defaults_missing_lights() -> None:
    curves = BrightnessCurveSet({"light.a": {"80": 100}})
    assert curves.translate("light.a", 255) == 255
    assert curves.translate("light.missing", 200) == 200


def test_prepare_always_includes_zero_and_full() -> None:
    prepared = prepare_brightness_config({"40": 20})
    assert prepared[0] == (0, 0)
    assert prepared[-1][0] == 255


def test_export_for_ui_includes_samples() -> None:
    curves = BrightnessCurveSet({"light.a": {"50": 100}})
    payload = curves.export_for_ui(["light.a"])
    assert "points" in payload["light.a"]
    assert len(payload["light.a"]["samples"]) == 101
    assert payload["light.a"]["samples"][0] == 0
    assert payload["light.a"]["samples"][50] == 100


def test_binary_threshold_is_step() -> None:
    curve = BrightnessCurve({"45": 100}, binary=True)
    assert curve.threshold == 45
    # 44% room → off, 45% → on
    assert curve.sample_percent(44) == 0
    assert curve.sample_percent(45) == 100
    assert curve.translate(round(44 * 255 / 100)) == 0
    assert curve.translate(round(45 * 255 / 100)) == 255


def test_binary_config_helpers() -> None:
    assert binary_config_from_threshold(1) == {"1": 100}
    assert binary_config_from_threshold(45) == {"44": 0, "45": 100}
    assert threshold_from_config({"44": 0, "45": 100}) == 45


def test_binary_export_marks_threshold() -> None:
    curves = BrightnessCurveSet(
        {"light.switch": {"40": 100}},
        binary_lights={"light.switch"},
    )
    payload = curves.export_for_ui(["light.switch"])
    assert payload["light.switch"]["binary"] is True
    assert payload["light.switch"]["threshold"] == 40


# ---------------------------------------------------------------------------
# Color temperature curve tests
# ---------------------------------------------------------------------------


def test_normalize_color_temp_config_valid_and_boundaries() -> None:
    raw = {"0": 1000, "50": "2700", "100": 10000}
    assert normalize_color_temp_config(raw) == {"0": 1000, "50": 2700, "100": 10000}


def test_normalize_color_temp_config_drops_invalid_entries() -> None:
    raw = {
        "-1": 2700,
        "101": 2700,
        "20": 999,
        "30": 10001,
        "bad": 2700,
        "40": "not-a-number",
        "50": None,
        "60": 3000,
    }
    assert normalize_color_temp_config(raw) == {"60": 3000}


def test_normalize_color_temp_config_none_and_empty() -> None:
    assert normalize_color_temp_config(None) == {}
    assert normalize_color_temp_config({}) == {}


def test_color_temp_curve_uncustomized() -> None:
    for cfg in (None, {}):
        curve = ColorTempCurve(cfg, min_kelvin=2000, max_kelvin=5000)
        assert curve.custom is False
        assert curve.translate(0) is None
        assert curve.translate(128) is None
        assert curve.translate(255) is None
        assert curve.sample_kelvin(0) == 2000
        assert curve.sample_kelvin(50) == 3500
        assert curve.sample_kelvin(100) == 5000
        assert curve.as_percent_points() == []


def test_color_temp_curve_explicit_endpoints_piecewise_linear() -> None:
    curve = ColorTempCurve({"0": 2000, "50": 2400, "100": 4500})
    assert curve.custom is True
    assert curve.sample_kelvin(0) == 2000
    assert curve.sample_kelvin(25) == 2200
    assert curve.sample_kelvin(50) == 2400
    assert curve.sample_kelvin(75) == 3450
    assert curve.sample_kelvin(100) == 4500

    assert curve.translate(0) is None
    assert curve.translate(255) == 4500
    mid = curve.translate(128)
    assert mid is not None
    assert abs(mid - 2400) <= 20


def test_color_temp_curve_missing_endpoints_clamps_flat() -> None:
    curve = ColorTempCurve({"20": 2200, "80": 4000})
    assert curve.custom is True
    assert curve.sample_kelvin(0) == 2200
    assert curve.sample_kelvin(10) == 2200
    assert curve.sample_kelvin(20) == 2200
    assert curve.sample_kelvin(50) == 3100
    assert curve.sample_kelvin(80) == 4000
    assert curve.sample_kelvin(95) == 4000
    assert curve.sample_kelvin(100) == 4000
    assert curve.translate(255) == 4000


def test_color_temp_curve_single_point_constant() -> None:
    curve = ColorTempCurve({"50": 2700})
    assert curve.custom is True
    for pct in (0, 25, 50, 75, 100):
        assert curve.sample_kelvin(pct) == 2700
    assert curve.translate(0) is None
    assert curve.translate(1) == 2700
    assert curve.translate(128) == 2700
    assert curve.translate(255) == 2700


def test_color_temp_curve_as_percent_points_sorted() -> None:
    curve = ColorTempCurve({"100": 4500, "0": 2000, "50": 2400})
    assert curve.as_percent_points() == [
        {"virtual": 0, "kelvin": 2000},
        {"virtual": 50, "kelvin": 2400},
        {"virtual": 100, "kelvin": 4500},
    ]


def test_color_temp_curve_set_from_options() -> None:
    options = {
        "color_temp_curves": {
            "light.a": {"0": 2000, "100": 4000},
            "light.empty": {},
            "light.invalid": {"bad": "x", "150": 3000},
            "light.none": None,
        }
    }
    curves = ColorTempCurveSet.from_options(options, min_kelvin=2200, max_kelvin=5200)
    assert curves.translate("light.a", 255) == 4000
    assert curves.translate("light.empty", 255) is None
    assert curves.translate("light.invalid", 255) is None
    assert curves.translate("light.none", 255) is None
    assert curves.as_options() == {"light.a": {"0": 2000, "100": 4000}}

    # Non-dict top-level option is safely ignored.
    bad_curves = ColorTempCurveSet.from_options({"color_temp_curves": "not-a-dict"})
    assert bad_curves.as_options() == {}


def test_color_temp_curve_set_translate_set_remove_prune() -> None:
    curves = ColorTempCurveSet(
        {
            "light.a": {"0": 2200, "100": 4200},
            "light.b": {"50": 3000},
        }
    )
    assert curves.translate("light.a", 255) == 4200
    assert curves.translate("light.missing", 255) is None

    # Replace curve for light.a
    curves.set_curve("light.a", {"0": 2500, "100": 5000})
    assert curves.translate("light.a", 255) == 5000

    # Passing {} clears back to uncustomized
    curves.set_curve("light.a", {})
    assert curves.translate("light.a", 255) is None
    assert curves.get("light.a").custom is False
    assert "light.a" not in curves.as_options()

    # Re-add and remove_curve
    curves.set_curve("light.c", {"50": 2800})
    assert curves.translate("light.c", 128) == 2800
    curves.remove_curve("light.c")
    assert curves.translate("light.c", 128) is None
    assert curves.get("light.c").custom is False

    # Prune drops lights not in allowed set
    curves.set_curve("light.keep", {"50": 3500})
    curves.prune({"light.keep"})
    assert list(curves.as_options().keys()) == ["light.keep"]


def test_color_temp_curve_set_as_options_only_custom() -> None:
    curves = ColorTempCurveSet({"light.a": {"0": 2000, "100": 4000}})
    # Accessing an unconfigured light via get() should not add it to as_options()
    uncustom = curves.get("light.default")
    assert uncustom.custom is False
    assert curves.as_options() == {"light.a": {"0": 2000, "100": 4000}}


def test_color_temp_curve_set_export_for_ui() -> None:
    curves = ColorTempCurveSet(
        {"light.a": {"0": 2000, "100": 4000}},
        min_kelvin=2100,
        max_kelvin=5100,
    )
    payload = curves.export_for_ui(["light.a", "light.b"])

    a = payload["light.a"]
    assert a["custom"] is True
    assert a["points"] == [{"virtual": 0, "kelvin": 2000}, {"virtual": 100, "kelvin": 4000}]
    assert len(a["samples"]) == 101
    assert a["samples"][0] == 2000
    assert a["samples"][50] == 3000
    assert a["samples"][100] == 4000
    assert a["min_kelvin"] == 2100
    assert a["max_kelvin"] == 5100

    b = payload["light.b"]
    assert b["custom"] is False
    assert b["points"] == []
    assert len(b["samples"]) == 101
    assert b["samples"][0] == 2100
    assert b["samples"][50] == 3600
    assert b["samples"][100] == 5100
    assert b["min_kelvin"] == 2100
    assert b["max_kelvin"] == 5100

