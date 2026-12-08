// "Now playing" label in the top bar centre, next to the Pomodoro countdown.
// Watches MPRIS players (Brave/YouTube, Spotify, Decibels, ...) on the session bus.
// Shown only while something is Playing; hidden (button + container) otherwise.
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

const NS = 'org.mpris.MediaPlayer2';
const PLAYER = 'org.mpris.MediaPlayer2.Player';
const MAX = 42;

export const MusicPanelButton = GObject.registerClass(
class MusicPanelButton extends PanelMenu.Button {
    _init() {
        super._init(0.5, 'Now playing');
        this._label = new St.Label({y_align: Clutter.ActorAlign.CENTER, text: ''});
        this.add_child(this._label);
        this._players = new Map();   // bus name -> {proxy, id, since}
        this._current = null;
        this.menu.addAction('Play / pause', () => this._call('PlayPause'));
        this.menu.addAction('Next', () => this._call('Next'));
        this.menu.addAction('Previous', () => this._call('Previous'));
        this._bus = Gio.DBus.session;
        this._sub = this._bus.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus',
            'NameOwnerChanged', '/org/freedesktop/DBus', NS, Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE,
            (_c, _s, _p, _i, _n, params) => {
                const [name, oldOwner, newOwner] = params.deep_unpack();
                if (oldOwner) this._remove(name);
                if (newOwner) this._add(name);
            });
        this._bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'ListNames', null, null, Gio.DBusCallFlags.NONE, -1, null, (c, res) => {
                try {
                    const [names] = c.call_finish(res).deep_unpack();
                    names.filter(n => n.startsWith(`${NS}.`)).forEach(n => this._add(n));
                } catch (e) { console.error(`navigation music: ${e}`); }
            });
        this.sync();
    }

    _add(name) {
        if (this._players.has(name) || !name.startsWith(`${NS}.`)) return;
        const entry = {proxy: null, id: 0, since: 0};
        this._players.set(name, entry);
        Gio.DBusProxy.new(this._bus, Gio.DBusProxyFlags.GET_INVALIDATED_PROPERTIES, null, name,
            '/org/mpris/MediaPlayer2', PLAYER, null, (_o, res) => {
                try {
                    const proxy = Gio.DBusProxy.new_finish(res);
                    if (this._players.get(name) !== entry) return;   // removed meanwhile
                    entry.proxy = proxy;
                    entry.id = proxy.connect('g-properties-changed', () => this.sync());
                    this.sync();
                } catch (e) { console.error(`navigation music: ${name}: ${e}`); }
            });
    }

    _remove(name) {
        const e = this._players.get(name);
        if (!e) return;
        if (e.proxy && e.id) e.proxy.disconnect(e.id);
        this._players.delete(name);
        this.sync();
    }

    _text(proxy) {
        const md = proxy.get_cached_property('Metadata')?.deep_unpack() ?? {};
        const title = md['xesam:title']?.deep_unpack() ?? '';
        const artists = md['xesam:artist']?.deep_unpack() ?? [];
        if (!title) return '';
        const artist = Array.isArray(artists) && artists.length && artists[0] ? `${artists[0]} – ` : '';
        let t = `${artist}${title}`;
        if (t.length > MAX) t = `${t.slice(0, MAX - 1)}…`;
        return `♪ ${t}`;
    }

    sync() {
        let best = null, bestText = '';
        for (const e of this._players.values()) {
            if (!e.proxy) continue;
            const playing = e.proxy.get_cached_property('PlaybackStatus')?.unpack() === 'Playing';
            if (!playing) { e.since = 0; continue; }
            if (!e.since) e.since = Date.now();
            const text = this._text(e.proxy);
            if (text && (!best || e.since > best.since)) { best = e; bestText = text; }
        }
        this._current = best;
        this._label.text = bestText;
        const show = !!best;
        this.visible = show;
        if (this.container) this.container.visible = show;
    }

    _call(method) {
        this._current?.proxy?.call(method, null, Gio.DBusCallFlags.NONE, -1, null, null);
    }

    destroy() {
        if (this._sub) this._bus.signal_unsubscribe(this._sub);
        this._sub = 0;
        for (const name of [...this._players.keys()]) this._remove(name);
        super.destroy();
    }
});
