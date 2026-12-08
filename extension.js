// Quick Settings toggles for this laptop ("navigation" area):
//   ComputeMint  - runs ~/.local/bin/computemint on|off (server is off at boot)
//   Caffeine     - inhibits screen blank/lock and suspend, forever or for a set time
//   Pomodoro     - study/break timer with a countdown in the top bar (from the ThinkPad's extension)
//   Music        - now-playing title (MPRIS) next to the countdown, only while playing (musicPanel.js)
//   VPN          - Cloudflare WARP on/off (whole system, every browser/app) via warp-cli; Tailscale untouched
//   GPU          - RTX 5090 max/stock/undervolt/super via root helper /usr/local/sbin/gpu-mode (live, no restart)
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {QuickToggle, QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {RadioMicToggle} from './radioMic.js';
import {AudioMixerToggle} from './audioMixer.js';
import {StudyLayoutToggle, LayoutBus} from './studyLayout.js';
import {MusicPanelButton} from './musicPanel.js';

const CM = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'computemint']);
const INHIBIT_SUSPEND = 4, INHIBIT_IDLE = 8;
const POMODOROS = [[25, 5], [50, 10], [90, 15]];
const GPU_MODE = '/usr/local/sbin/gpu-mode';
const WARP = ['warp-cli', '--accept-tos'];
const GPU_PINS = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'gpu-pins.json']); // written by gpu-guard
const GPU_MODES = [
    // watts/speed/amps measured at full load on 2026-10-24 (gpu-power-modes memory)
    ['max', 'Max', 'Max · 600 W · 100% · 9.2 A', 'power-profile-performance-symbolic'],
    ['stock', 'Stock', 'Stock · 575 W · 98% · 8.8 A', 'power-profile-balanced-symbolic'],
    ['undervolt', 'Undervolt', 'Undervolt · 545 W · 98% · 8.3 A', 'power-profile-power-saver-symbolic'],
    ['super', 'Super undervolt', 'Super UV · 405 W · 84% · 6.2 A', 'power-profile-power-saver-symbolic'],
];

function run(argv, cb) {
    try {
        const p = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE);
        p.communicate_utf8_async(null, null, (proc, res) => {
            let out = '';
            try {
                [, out] = proc.communicate_utf8_finish(res);
            } catch (e) {
                logError(e, 'navigation: ' + argv.join(' '));
            }
            cb?.((out ?? '').trim(), proc.get_successful());
        });
    } catch (e) {
        logError(e, 'navigation: ' + argv.join(' '));
        cb?.('', false);
    }
}

const ComputeMintToggle = GObject.registerClass(
class ComputeMintToggle extends QuickToggle {
    _init(indicator) {
        super._init({title: 'ComputeMint', subtitle: 'Off', iconName: 'network-server-symbolic', toggleMode: false});
        this._indicator = indicator;
        this._busy = false;
        this.connect('clicked', () => this._flip());
        this.refresh();
        // systemd can change the units behind our back (crash, `computemint off` in a terminal)
        this._poll = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT_IDLE, 20, () => {
            this.refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    refresh() {
        if (this._busy)
            return;
        run([CM, 'state'], out => {
            if (this._busy)
                return;
            this.checked = out === 'on' || out === 'partial';
            this.subtitle = {on: 'On', off: 'Off', partial: 'Partly on'}[out] ?? 'Unknown';
            this._indicator.visible = this.checked;
        });
    }

    _flip() {
        if (this._busy)
            return;
        const turnOn = !this.checked;
        this._busy = true;
        this.checked = turnOn;
        this.subtitle = turnOn ? 'Starting…' : 'Stopping…';
        run([CM, turnOn ? 'on' : 'off'], (out, ok) => {
            this._busy = false;
            if (!ok)
                Main.notify('ComputeMint', out.split('\n').slice(-3).join('\n') || 'command failed');
            this.refresh();
        });
    }

    destroy() {
        GLib.source_remove(this._poll);
        super.destroy();
    }
});

const StayAwakeToggle = GObject.registerClass(
class StayAwakeToggle extends QuickMenuToggle {
    _init(gicon, indicator) {
        super._init({title: 'Caffeine', subtitle: 'Off', gicon, toggleMode: false});
        this._indicator = indicator;
        this._cookie = null;
        this._timer = 0;
        this.menu.setHeader(gicon, 'Caffeine', 'Screen stays on, no lock or suspend');
        for (const [label, min] of [['30 minutes', 30], ['1 hour', 60], ['2 hours', 120], ['4 hours', 240], ['Until turned off', 0]])
            this.menu.addAction(label, () => this.start(min));
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('Turn off', () => this.stop());
        this.connect('clicked', () => (this.checked ? this.stop() : this.start(0)));
    }

    start(minutes) {
        this._clearTimer();
        if (minutes > 0) {
            this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, minutes * 60, () => {
                this._timer = 0;
                this.stop();
                return GLib.SOURCE_REMOVE;
            });
            const until = GLib.DateTime.new_now_local().add_minutes(minutes).format('%H:%M');
            this.subtitle = `Until ${until}`;
        } else {
            this.subtitle = 'Until turned off';
        }
        this.checked = true;
        this._indicator.visible = true;
        if (this._cookie !== null)
            return;
        this._cookie = 0; // pending; stop() before the reply arrives must still release it
        Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager', 'org.gnome.SessionManager',
            'Inhibit', new GLib.Variant('(susu)', ['navigation@cafinatedowl', 0, 'Caffeine', INHIBIT_SUSPEND | INHIBIT_IDLE]),
            new GLib.VariantType('(u)'), Gio.DBusCallFlags.NONE, -1, null, (conn, res) => {
                try {
                    const [cookie] = conn.call_finish(res).deepUnpack();
                    // off-then-on before this reply: a second Inhibit is in flight, keep only one
                    if (this.checked && this._cookie === 0)
                        this._cookie = cookie;
                    else
                        this._uninhibit(cookie);
                } catch (e) {
                    logError(e, 'navigation: Inhibit');
                    this._cookie = null;
                    this.stop();
                }
            });
    }

    stop() {
        this._clearTimer();
        this.checked = false;
        this.subtitle = 'Off';
        this._indicator.visible = false;
        if (this._cookie)
            this._uninhibit(this._cookie);
        this._cookie = null;
    }

    _uninhibit(cookie) {
        Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager', 'org.gnome.SessionManager',
            'Uninhibit', new GLib.Variant('(u)', [cookie]), null, Gio.DBusCallFlags.NONE, -1, null, null);
    }

    _clearTimer() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
    }

    destroy() {
        this.stop();
        super.destroy();
    }
});

const PomodoroToggle = GObject.registerClass(
class PomodoroToggle extends QuickMenuToggle {
    _init(panelLabel) {
        super._init({title: 'Pomodoro', subtitle: 'Off', iconName: 'alarm-symbolic', toggleMode: false});
        this._label = panelLabel;
        this._timer = 0;
        this.menu.setHeader('alarm-symbolic', 'Pomodoro');
        for (const [work, rest] of POMODOROS)
            this.menu.addAction(`Study ${work} min · break ${rest} min`, () => this.start(work, rest));
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('Stop', () => this.stop());
        this.connect('clicked', () => (this._timer ? this.stop() : this.start(25, 5)));
    }

    start(work, rest) {
        this.stop();
        this._work = work;
        this._rest = rest;
        this._phase('Study', work);
    }

    _phase(name, minutes) {
        this._name = name;
        this._endTime = GLib.get_monotonic_time() + minutes * 60 * 1e6;
        this.checked = true;
        this._tick();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => this._tick());
    }

    _tick() {
        const left = Math.max(0, Math.round((this._endTime - GLib.get_monotonic_time()) / 1e6));
        const text = `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
        this.subtitle = `${this._name} · ${text}`;
        this._label.text = `${this._name === 'Study' ? '📖' : '☕'} ${text}`;
        this._label.show();
        if (left > 0)
            return GLib.SOURCE_CONTINUE;
        this._timer = 0;
        if (this._name === 'Study') {
            Main.notify('Pomodoro', `Study done — take a ${this._rest} min break`);
            this._phase('Break', this._rest);
        } else {
            Main.notify('Pomodoro', 'Break over — back to study');
            this._phase('Study', this._work);
        }
        return GLib.SOURCE_REMOVE;
    }

    stop() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this.checked = false;
        this.subtitle = 'Off';
        this._label.hide();
    }

    destroy() {
        this.stop();
        super.destroy();
    }
});

const GpuToggle = GObject.registerClass(
class GpuToggle extends QuickMenuToggle {
    _init() {
        super._init({title: 'GPU', subtitle: 'Max', iconName: GPU_MODES[0][3], toggleMode: false});
        this._busy = false;
        this._mode = 'max';
        this._lastSaving = 'undervolt';
        this._items = {};
        this.menu.setHeader('power-profile-performance-symbolic', 'RTX 5090 power', 'Full-load watts · speed · hottest pin');
        for (const [mode, , label] of GPU_MODES)
            this._items[mode] = this.menu.addAction(label, () => this._set(mode));
        // click: max <-> the last saving mode picked
        this.connect('clicked', () => this._set(this._mode === 'max' ? this._lastSaving : 'max'));
        this.refresh();
    }

    refresh() {
        if (this._busy)
            return;
        run([GPU_MODE, 'state'], (out, ok) => {
            if (!this._busy)
                this._show(ok ? out : 'missing');
        });
    }

    _show(mode) {
        this._mode = mode;
        const m = GPU_MODES.find(g => g[0] === mode);
        this.subtitle = m ? m[1] : {custom: 'Custom', missing: 'Setup needed'}[mode] ?? mode;
        // under load show the hottest 12V-2x6 pin; short names so it fits the tile
        const amps = this._worstPin();
        if (amps !== null && amps > 2 && mode !== 'missing')
            this.subtitle = `${{undervolt: 'UV', super: 'Super UV'}[mode] ?? this.subtitle} · ${amps.toFixed(1)} A`;
        this.iconName = m ? m[3] : GPU_MODES[0][3];
        this.checked = mode !== 'max' && mode !== 'missing';
        for (const [k, item] of Object.entries(this._items))
            item.setOrnament(k === mode ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
    }

    _worstPin() {
        try {
            const [, bytes] = GLib.file_get_contents(GPU_PINS);
            const d = JSON.parse(new TextDecoder().decode(bytes));
            return Date.now() / 1000 - d.t < 10 ? d.worst_a : null;
        } catch {
            return null;
        }
    }

    _set(mode) {
        if (this._busy)
            return;
        if (mode === 'undervolt' || mode === 'super')
            this._lastSaving = mode;
        this._busy = true;
        this.subtitle = 'Switching…';
        run(['sudo', '-n', GPU_MODE, mode], (out, ok) => {
            this._busy = false;
            if (!ok)
                Main.notify('GPU', out.includes('password') || out.includes('not found') || !out
                    ? 'One-time setup needed: bash ~/Documents/docs/gpu-mode-setup.sh' : out);
            this.refresh();
        });
    }
});

const NavigationIndicator = GObject.registerClass(
class NavigationIndicator extends SystemIndicator {
    _init(path) {
        super._init();
        const awakeIcon = Gio.icon_new_for_string(`${path}/icons/stay-awake-symbolic.svg`);
        const cmIcon = this._addIndicator();
        cmIcon.icon_name = 'network-server-symbolic';
        cmIcon.visible = false;
        const awakeDot = this._addIndicator();
        awakeDot.gicon = awakeIcon;
        awakeDot.visible = false;
        this.computeMint = new ComputeMintToggle(cmIcon);
        this.stayAwake = new StayAwakeToggle(awakeIcon, awakeDot);
        // the countdown lives in the top bar's centre, just left of the clock (PomodoroPanelButton)
        this.pomoLabel = new St.Label({y_align: 2, visible: false});
        this.pomodoro = new PomodoroToggle(this.pomoLabel);
        this.gpu = new GpuToggle();
        const vpnDot = this._addIndicator();
        vpnDot.icon_name = 'network-vpn-symbolic';
        vpnDot.visible = false;
        this.vpn = new VpnToggle(vpnDot);
        this.radioMic = new RadioMicToggle();
        this.audioMixer = new AudioMixerToggle();
        this.studyLayout = new StudyLayoutToggle();
        this.quickSettingsItems.push(this.computeMint, this.stayAwake, this.pomodoro, this.gpu, this.vpn, this.radioMic, this.audioMixer, this.studyLayout);
    }

    destroy() {
        this.quickSettingsItems.forEach(item => item.destroy());
        super.destroy();
    }
});

// Top-bar SSD temperature, read from the ssd-guard root service (/run/ssd-guard/now, every 10 s).
const SSD_NOW = '/run/ssd-guard/now';
const SsdTempButton = GObject.registerClass(
class SsdTempButton extends PanelMenu.Button {
    _init() {
        super._init(0.5, 'SSD temperature');
        this._label = new St.Label({text: 'SSD …', y_align: 2, style: 'padding: 0 4px;'});
        this.add_child(this._label);
        this._detail = new PopupMenu.PopupMenuItem('', {reactive: false});
        this.menu.addMenuItem(this._detail);
        this._refresh();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 10, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _refresh() {
        let t = null, c = '?', thr = '?', when = '';
        try {
            const [ok, bytes] = GLib.file_get_contents(SSD_NOW);
            const f = new TextDecoder().decode(bytes).trim().split(/\s+/);
            // "YYYY-MM-DD HH:MM:SS temp ctrl throttle"
            if (ok && f.length >= 5 && /^\d+$/.test(f[2])) {
                when = f[1]; t = parseInt(f[2]); c = f[3]; thr = f[4];
            }
        } catch (_e) {}
        if (t === null) {
            this._label.text = 'SSD ?';
            this._label.style = 'padding: 0 4px;';
            this._detail.label.text = 'No reading (is ssd-guard running?)';
            return;
        }
        this._label.text = `SSD ${t}°`;
        const color = t >= 75 ? '#ff5555' : t >= 65 ? '#ffb347' : '';
        this._label.style = `padding: 0 4px;${color ? ` color: ${color}; font-weight: bold;` : ''}`;
        this._detail.label.text = `Drive ${t} °C · controller ${c} °C\nThrottle events (lifetime): ${thr}\nUpdated ${when} · warns at 65 °C, urgent at 75 °C`;
    }

    destroy() {
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = null;
        }
        super.destroy();
    }
});

const PomodoroPanelButton = GObject.registerClass(
class PomodoroPanelButton extends PanelMenu.Button {
    _init(toggle, label) {
        super._init(0.5, 'Pomodoro');
        this.add_child(label);
        // nothing in the bar while the timer is off; the button appears only while it runs
        const sync = () => { this.visible = label.visible; if (this.container) this.container.visible = label.visible; };
        label.connect('notify::visible', sync);
        sync();
        for (const [work, rest] of POMODOROS)
            this.menu.addAction(`Study ${work} min · break ${rest} min`, () => toggle.start(work, rest));
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('Stop', () => toggle.stop());
    }
});

export default class NavigationExtension extends Extension {
    enable() {
        this._indicator = new NavigationIndicator(this.path);
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
        // index 0 of the right box; Vitals enables after us at index 0 too, so this lands just right of it
        this._ssd = new SsdTempButton();
        Main.panel.addToStatusArea('navigationSsdTemp', this._ssd, 0, 'right');
        // Pomodoro countdown in the centre box, left of the clock/calendar
        this._pomoBtn = new PomodoroPanelButton(this._indicator.pomodoro, this._indicator.pomoLabel);
        Main.panel.addToStatusArea('navigationPomodoro', this._pomoBtn, 0, 'center');
        this._pomoBtn.container.visible = this._pomoBtn.visible;   // hidden until the timer runs
        // now-playing title, left of the Pomodoro countdown; hidden unless something is Playing
        this._music = new MusicPanelButton();
        Main.panel.addToStatusArea('navigationMusic', this._music, 0, 'center');
        this._music.sync();
        try { this._layoutBus = new LayoutBus(); } catch (e) { console.error(`navigation: layout bus failed: ${e}`); }
        this._menuId = Main.panel.statusArea.quickSettings.menu.connect('open-state-changed', (_m, open) => {
            if (open) {
                this._indicator.computeMint.refresh();
                this._indicator.gpu.refresh();
                this._indicator.vpn.refresh();
            }
        });
    }

    disable() {
        Main.panel.statusArea.quickSettings.menu.disconnect(this._menuId);
        this._layoutBus?.destroy();
        this._layoutBus = null;
        this._ssd?.destroy();
        this._ssd = null;
        this._indicator.destroy();   // stops the timer while the label still exists
        this._indicator = null;
        this._pomoBtn?.destroy();
        this._pomoBtn = null;
        this._music?.destroy();
        this._music = null;
    }
}
