//! What the tray button looks like: the HDR icon, the panel, and the add-on's icon.

use crate::gdip::*;
use core::ptr::null_mut;

/// A rounded rectangle.
pub fn round(r: RectF, radius: f32) -> Path {
    let mut p = null_mut();
    unsafe {
        GdipCreatePath(FILL_ALTERNATE, &mut p);
        let d = (radius * 2.0).min(r.w.min(r.h));
        GdipAddPathArc(p, r.x, r.y, d, d, 180.0, 90.0);
        GdipAddPathArc(p, r.right() - d, r.y, d, d, 270.0, 90.0);
        GdipAddPathArc(p, r.right() - d, r.bottom() - d, d, d, 0.0, 90.0);
        GdipAddPathArc(p, r.x, r.bottom() - d, d, d, 90.0, 90.0);
        GdipClosePathFigure(p);
    }
    Path(p)
}

/// A transparent square to draw on, with smoothing on.
fn canvas(size: i32) -> (Image, Graphics) {
    let mut bmp = null_mut();
    unsafe { GdipCreateBitmapFromScan0(size, size, 0, FORMAT_32BPP_ARGB, null_mut(), &mut bmp) };
    let bmp = Image(bmp);
    let mut g = null_mut();
    unsafe { GdipGetImageGraphicsContext(bmp.0, &mut g) };
    let g = Graphics(g);
    unsafe {
        GdipSetSmoothingMode(g.0, SMOOTHING_ANTIALIAS);
        GdipSetPixelOffsetMode(g.0, PIXEL_OFFSET_HIGH_QUALITY);
        GdipGraphicsClear(g.0, 0x00FF_FFFF); // transparent
    }
    (bmp, g)
}

/// The tray icon: just the letters "HDR", as big as the icon allows, in the taskbar's text color
/// like the clock and battery percentage next to it. Bright when HDR is on, faded when it's off.
pub fn tray_icon(size: i32, on: bool, dark_taskbar: bool) -> Image {
    let (bmp, g) = canvas(size);
    let s = size as f32;
    // White or near-black like Windows' own taskbar text. Off is see-through rather than gray, so
    // it also suits a colored or transparent taskbar.
    let color = match (on, dark_taskbar) {
        (true, true) => 0xFFFF_FFFF,
        (true, false) => 0xE400_0000,
        (false, true) => 0x73FF_FFFF,
        (false, false) => 0x7300_0000,
    };
    if let Some(letters) = hdr_letters(RectF::new(0.0, 0.0, s, s), 1.0, 0.9) {
        let br = solid(color);
        unsafe { GdipFillPath(g.0, br.0, letters.0) };
    }
    drop(g);
    bmp
}

/// The letters "HDR" of the tray icon and the panel: the heaviest Segoe, set a little tighter and
/// squeezed sideways so they can fill more of the height while staying thick. As big as fits in
/// the given share of the box's width and height and centered, with the top and bottom of the
/// letters on whole pixels so they stay crisp.
fn hdr_letters(bx: RectF, max_w: f32, max_h: f32) -> Option<Path> {
    const GAP: f32 = 0.08; // space between the letters, as a share of their height
    const NARROW: f32 = 0.54; // width kept when squeezing sideways
    let (font, style) = family("Segoe UI Black").map(|f| (f, STYLE_REGULAR)).or_else(|| family("Segoe UI").map(|f| (f, STYLE_BOLD)))?;
    let mut typographic = null_mut();
    unsafe { GdipStringFormatGetGenericTypographic(&mut typographic) };
    let origin = RectF::default();
    let text = |s: &str| {
        let mut p = null_mut();
        unsafe { GdipCreatePath(FILL_ALTERNATE, &mut p) };
        let p = Path(p);
        let chars = hdr_core::win::wide(s);
        let mut b = RectF::default();
        unsafe {
            GdipAddPathString(p.0, chars.as_ptr(), s.len() as i32, font.0, style, 100.0, &origin, typographic);
            GdipGetPathWorldBounds(p.0, &mut b, null_mut(), null_mut());
        }
        (p, b)
    };
    // Each letter on its own, placed side by side with the set gap.
    let letters = [text("H"), text("D"), text("R")];
    let height = letters.iter().map(|(_, b)| b.h).fold(0.0, f32::max);
    let mut all = null_mut();
    unsafe { GdipCreatePath(FILL_ALTERNATE, &mut all) };
    let path = Path(all);
    let mut x = 0.0;
    for (p, b) in &letters {
        transform(p, |m| unsafe {
            GdipTranslateMatrix(m, x - b.x, 0.0, MATRIX_PREPEND);
        });
        unsafe { GdipAddPathPath(path.0, p.0, 0) };
        x += b.w + GAP * height;
    }
    let mut b = RectF::default();
    unsafe { GdipGetPathWorldBounds(path.0, &mut b, null_mut(), null_mut()) };
    if b.w <= 0.0 || b.h <= 0.0 {
        return None;
    }
    let fit = (bx.w * max_w / (b.w * NARROW)).min(bx.h * max_h / b.h);
    let th = (b.h * fit).floor().max(1.0);
    let k = th / b.h;
    let tw = b.w * NARROW * k;
    let (left, top) = ((bx.x + (bx.w - tw) / 2.0).round(), (bx.y + (bx.h - th) / 2.0).round());
    transform(&path, |m| unsafe {
        GdipTranslateMatrix(m, left, top, MATRIX_PREPEND);
        GdipScaleMatrix(m, k * NARROW, k, MATRIX_PREPEND);
        GdipTranslateMatrix(m, -b.x, -b.y, MATRIX_PREPEND);
    });
    Some(path)
}

/// Moves or scales a path by a matrix that `build` sets up.
fn transform(path: &Path, build: impl FnOnce(Gp)) {
    let mut m = null_mut();
    unsafe { GdipCreateMatrix(&mut m) };
    let m = Matrix(m);
    build(m.0);
    unsafe { GdipTransformPath(path.0, m.0) };
}

/// The add-on's icon in Edge: an amber "HDR" badge, colored so it shows on light and dark
/// toolbars alike.
pub fn addon_icon(size: i32) -> Image {
    let (bmp, g) = canvas(size);
    let s = size as f32;
    let bx = RectF::new(0.0, s * 0.12, s, s * 0.76);
    let fg = 0xFF20_2020;
    let path = round(bx, s * 0.18);
    let area = RectF::new(0.0, bx.y - 1.0, s, bx.h + 2.0);
    let mut br = null_mut();
    unsafe { GdipCreateLineBrushFromRectWithAngle(&area, 0xFFFF_D84D, 0xFFFF_9100, 90.0, 0, WRAP_TILE, &mut br) };
    let br = Brush(br);
    unsafe { GdipFillPath(g.0, br.0, path.0) };

    // The letters, scaled to fill the middle of the badge.
    if let Some(fam) = family("Segoe UI Black").or_else(|| family("Segoe UI")) {
        let mut tp = null_mut();
        let mut typographic = null_mut();
        unsafe {
            GdipCreatePath(FILL_ALTERNATE, &mut tp);
            GdipStringFormatGetGenericTypographic(&mut typographic);
        }
        let text_path = Path(tp);
        let letters = hdr_core::win::wide("HDR");
        let origin = RectF::default();
        let mut b = RectF::default();
        unsafe {
            GdipAddPathString(text_path.0, letters.as_ptr(), 3, fam.0, STYLE_REGULAR, 100.0, &origin, typographic);
            GdipGetPathWorldBounds(text_path.0, &mut b, null_mut(), null_mut());
        }
        let pad_x = s * 0.13;
        let target = RectF::new(bx.x + pad_x, bx.y + bx.h * 0.22, bx.w - 2.0 * pad_x, bx.h * 0.56);
        if b.w > 0.0 && b.h > 0.0 {
            let mut m = null_mut();
            unsafe { GdipCreateMatrix(&mut m) };
            let m = Matrix(m);
            unsafe {
                GdipTranslateMatrix(m.0, target.x, target.y, MATRIX_PREPEND);
                GdipScaleMatrix(m.0, target.w / b.w, target.h / b.h, MATRIX_PREPEND);
                GdipTranslateMatrix(m.0, -b.x, -b.y, MATRIX_PREPEND);
                GdipTransformPath(text_path.0, m.0);
            }
            let br = solid(fg);
            unsafe { GdipFillPath(g.0, br.0, text_path.0) };
        }
    }
    drop(g);
    bmp
}

/// Everything the panel shows.
#[derive(Clone, Copy)]
pub struct Panel {
    pub state: i32, // -1 unsupported, 0 off, 1 on, -2 not read yet
    pub busy: bool,
    pub message: Option<&'static str>, // error text, if the last switch failed
    pub dark: bool,
    pub auto: bool,        // "Automatic for Netflix"
    pub for_netflix: bool, // HDR is on because the Netflix add-on turned it on
    pub scale: f32,
}

pub const PANEL_WIDTH: f32 = 280.0;
const ROW: f32 = 60.0; // height of each row: the HDR switch, then "Automatic for Netflix"
const MESSAGE: f32 = 40.0; // extra height for an error message, between the rows
const PAD: f32 = 16.0; // space at the left and right
const SWITCH_W: f32 = 44.0;
const SWITCH_H: f32 = 22.0;

/// Where the line between the rows is. It moves down to make room when there's an error to show.
pub fn divider(p: &Panel) -> f32 {
    if p.message.is_some() { ROW + MESSAGE } else { ROW }
}

/// How tall the panel is for what it shows.
pub fn panel_height(p: &Panel) -> f32 {
    divider(p) + ROW
}

/// Rounds like .NET's Math.Round (halves go to the even number), so sizes match the C# version.
pub fn scaled(v: f32, scale: f32) -> i32 {
    (v * scale).round_ties_even() as i32
}

fn with_alpha(argb: u32, alpha: u32) -> u32 {
    (argb & 0x00FF_FFFF) | (alpha << 24)
}

pub fn paint_panel(g: Gp, w: i32, h: i32, p: &Panel) {
    let s = |v: f32| scaled(v, p.scale);
    let sf = |v: f32| s(v) as f32;
    let dark = p.dark;
    let bg = if dark { 0xFF2C_2C2C } else { 0xFFF9_F9F9 };
    let fg = if dark { 0xFFFF_FFFF } else { 0xFF1A_1A1A };
    let sub = if dark { 0xFFC8_C8C8 } else { 0xFF60_6060 };
    let accent = if dark { 0xFF4C_C2FF } else { 0xFF00_67C0 };
    let warn = if dark { 0xFFFC_B900 } else { 0xFF9D_5D00 };
    let border = if dark { 0xFF46_4646 } else { 0xFFDA_DADA };

    unsafe {
        GdipSetSmoothingMode(g, SMOOTHING_ANTIALIAS);
        GdipSetTextRenderingHint(g, TEXT_CLEARTYPE_GRIDFIT);
        GdipGraphicsClear(g, bg);
        let line = pen(border, 1.0);
        GdipDrawRectangleI(g, line.0, 0, 0, w - 1, h - 1);
    }

    let row_title = font("Segoe UI Semibold", 10.0);
    let small = font("Segoe UI", 9.0);
    let fg_brush = solid(fg);
    let sub_brush = solid(sub);
    let at = |x: f32, y: f32| RectF::new(sf(x), sf(y), 0.0, 0.0);
    // Both rows look alike, like Windows' own settings: a title, a line of detail under it, and
    // a switch on the right.
    let row = |top: f32, title: &str, detail: &str| {
        text(g, title, &row_title, &fg_brush, at(PAD, top + 10.0));
        text(g, detail, &small, &sub_brush, at(PAD, top + 31.0));
    };

    let on = p.state == 1;
    let detail = match p.state {
        1 if p.for_netflix => "Turned on for Netflix",
        1 => "On",
        0 => "Off",
        -1 => "No HDR screen connected",
        _ => "",
    };
    row(0.0, "HDR", detail);

    // Why the last switch failed, in the room made for it below the HDR row.
    if let Some(msg) = p.message {
        let warn_brush = solid(warn);
        let bx = RectF::new(sf(PAD), sf(ROW - 2.0), (w - s(2.0 * PAD)) as f32, sf(32.0));
        text_middle(g, msg, &small, &warn_brush, bx);
    }

    let d = divider(p);
    unsafe {
        let line = pen(border, 1.0);
        GdipDrawLineI(g, line.0, s(14.0), s(d), w - s(14.0), s(d));
    }
    row(d, "Automatic for Netflix", "For HDR titles played full screen");

    let sw_x = (w - s(PAD + SWITCH_W)) as f32;
    if p.state >= 0 {
        let sw = RectF::new(sw_x, sf((ROW - SWITCH_H) / 2.0), sf(SWITCH_W), sf(SWITCH_H));
        draw_switch(g, sw, on, p.busy, accent, sub, dark, p.scale);
    }
    let sw = RectF::new(sw_x, sf(d + (ROW - SWITCH_H) / 2.0), sf(SWITCH_W), sf(SWITCH_H));
    draw_switch(g, sw, p.auto, false, accent, sub, dark, p.scale);
}

/// A Windows 11 style toggle switch.
#[allow(clippy::too_many_arguments)]
fn draw_switch(g: Gp, sw: RectF, on: bool, dim: bool, accent: u32, sub: u32, dark: bool, scale: f32) {
    let r = sw.h / 2.0;
    let alpha = if dim { 110 } else { 255 };
    let pill = round(sw, r);
    unsafe {
        if on {
            let br = solid(with_alpha(accent, alpha));
            GdipFillPath(g, br.0, pill.0);
        } else {
            let p = pen(with_alpha(sub, alpha), scale.max(1.0));
            GdipDrawPath(g, p.0, pill.0);
        }
    }
    let knob = sw.h * if on { 0.62 } else { 0.5 };
    let cx = if on { sw.right() - r } else { sw.x + r };
    let cy = sw.y + r;
    let knob_color = if on {
        if dark { 0xFF00_0000 } else { 0xFFFF_FFFF }
    } else {
        sub
    };
    let br = solid(with_alpha(knob_color, alpha));
    unsafe { GdipFillEllipse(g, br.0, cx - knob / 2.0, cy - knob / 2.0, knob, knob) };
}

/// Saves an image as a PNG file.
pub fn save_png(image: &Image, path: &std::path::Path) -> bool {
    let w = hdr_core::win::wide(&path.to_string_lossy());
    unsafe { GdipSaveImageToFile(image.0, w.as_ptr(), &PNG_ENCODER, core::ptr::null()) == 0 }
}

/// The tray icons at actual size and 4x zoom, on dark and light taskbars.
pub fn icon_sheet(size: i32) -> Image {
    let zoom = 4;
    let cell = size * zoom + 16;
    let (w, h) = (cell * 4, cell + size + 24);
    let mut bmp = null_mut();
    unsafe { GdipCreateBitmapFromScan0(w, h, 0, FORMAT_32BPP_ARGB, null_mut(), &mut bmp) };
    let sheet = Image(bmp);
    let mut g = null_mut();
    unsafe { GdipGetImageGraphicsContext(sheet.0, &mut g) };
    let g = Graphics(g);
    unsafe {
        GdipSetInterpolationMode(g.0, INTERPOLATION_NEAREST);
        GdipSetPixelOffsetMode(g.0, PIXEL_OFFSET_HALF);
    }
    let mut i = 0;
    for dark in [true, false] {
        for on in [true, false] {
            let bg = solid(if dark { 0xFF20_2020 } else { 0xFFEE_EEEE });
            let b = tray_icon(size, on, dark);
            unsafe {
                GdipFillRectangleI(g.0, bg.0, i * cell, 0, cell, h);
                GdipDrawImageRectI(g.0, b.0, i * cell + 8, 8, size * zoom, size * zoom);
                GdipDrawImageRectI(g.0, b.0, i * cell + 8, cell + 8, size, size);
            }
            i += 1;
        }
    }
    drop(g);
    sheet
}
