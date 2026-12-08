// Study layout: one click arranges the study windows across the two screens.
// Also exported on the session bus (org.cafinatedowl.Navigation /org/cafinatedowl/Navigation, interface org.cafinatedowl.Layout)
// so Claude can run:  gdbus call --session --dest org.cafinatedowl.Navigation --object-path /org/cafinatedowl/Navigation --method org.cafinatedowl.Layout.Apply study
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';

const IFACE = `<node><interface name="org.cafinatedowl.Layout">
  <method name="Apply"><arg type="s" direction="in" name="profile"/><arg type="s" direction="out" name="result"/></method>
  <method name="List"><arg type="s" direction="out" name="windows"/></method>
</interface></node>`;

function appKey(w) {
    return `${w.get_wm_class() ?? ''} ${w.get_gtk_application_id() ?? ''} ${w.get_sandboxed_app_id?.() ?? ''}`.toLowerCase();
}

function windows() {
    return global.get_window_actors().map(a => a.meta_window)
        .filter(w => w && w.get_window_type() === Meta.WindowType.NORMAL && !w.is_skip_taskbar());
}

function place(w, mon, r) {
    if (w.minimized) w.unminimize();
    try { w.unmaximize(); } catch (_e) { try { w.unmaximize(Meta.MaximizeFlags.BOTH); } catch (_e2) {} }
    if (w.get_monitor() !== mon) w.move_to_monitor(mon);
    w.move_resize_frame(true, Math.round(r.x), Math.round(r.y), Math.round(r.w), Math.round(r.h));
}

export function applyLayout(profile = 'study') {
    const mons = Main.layoutManager.monitors;
    if (!mons.length) return 'no monitors';
    const order = mons.map((m, i) => ({i, area: m.width * m.height})).sort((a, b) => b.area - a.area);
    const big = order[0].i, small = order.length > 1 ? order[1].i : order[0].i;
    const ws = global.workspace_manager.get_active_workspace();
    const B = ws.get_work_area_for_monitor(big), S = ws.get_work_area_for_monitor(small);
    const half = (A, side) => ({x: A.x + (side ? A.width / 2 : 0), y: A.y, w: A.width / 2, h: A.height});
    // newest window first for each app
    const all = windows().sort((a, b) => b.get_user_time() - a.get_user_time());
    const pick = key => all.find(w => appKey(w).includes(key));
    const plan = profile === 'study' ? [
        ['papers', big, half(B, 0)],
        ['obsidian', big, half(B, 1)],
        ['ptyxis', small, half(S, 0)],
        ['brave', small, {x: S.x + S.width / 2, y: S.y, w: S.width / 2, h: S.height * 0.65}],
        ['decibels', small, {x: S.x + S.width / 2, y: S.y + S.height * 0.65, w: S.width / 2, h: S.height * 0.35}],
    ] : [];
    if (!plan.length) return `unknown profile ${profile}`;
    const done = [];
    for (const [key, mon, r] of plan) {
        // every window of that app (e.g. two PDFs stack in the same spot); terminal = Ptyxis or GNOME Terminal
        const keys = key === 'ptyxis' ? ['ptyxis', 'org.gnome.terminal'] : [key];
        const ws_ = all.filter(w => keys.some(k => appKey(w).includes(k))).reverse();
        if (!ws_.length) continue;
        for (const w of ws_) {
            try { place(w, mon, r); } catch (e) { done.push(`${key}:error ${e.message}`); }
        }
        done.push(`${key}${ws_.length > 1 ? ' x' + ws_.length : ''}`);
    }
    const zap = pick('zapzap');
    if (zap) { try { zap.minimize(); done.push('zapzap:minimized'); } catch (_e) {} }
    return done.length ? `arranged ${done.join(', ')}` : 'no study windows open';
}

export function listWindows() {
    return JSON.stringify(windows().map(w => {
        const f = w.get_frame_rect();
        return {app: appKey(w).trim(), title: w.get_title(), monitor: w.get_monitor(), x: f.x, y: f.y, w: f.width, h: f.height, min: w.minimized};
    }));
}

export class LayoutBus {
    constructor() {
        this._obj = Gio.DBusExportedObject.wrapJSObject(IFACE, {
            Apply: p => applyLayout(p || 'study'),
            List: () => listWindows(),
        });
        this._obj.export(Gio.DBus.session, '/org/cafinatedowl/Navigation');
        this._name = Gio.bus_own_name(Gio.BusType.SESSION, 'org.cafinatedowl.Navigation', Gio.BusNameOwnerFlags.NONE, null, null, null);
    }
    destroy() {
        try { this._obj.unexport(); } catch (_e) {}
        if (this._name) Gio.bus_unown_name(this._name);
    }
}

export const StudyLayoutToggle = GObject.registerClass(
class StudyLayoutToggle extends QuickToggle {
    _init() {
        super._init({title: 'Study layout', subtitle: 'PDF | Obsidian', iconName: 'view-grid-symbolic', toggleMode: false});
        this.connect('clicked', () => {
            const res = applyLayout('study');
            this.subtitle = res.startsWith('arranged') ? `Done · ${res.split(',').length} windows` : res.slice(0, 30);
            Main.panel.closeQuickSettings?.();
        });
    }
});
