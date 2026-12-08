// Radio Mic controls share state with the local web page and audio service.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';

const CLIENT = GLib.build_filenamev([GLib.get_home_dir(), 'radio', 'mic', 'control.py']);

export const RadioMicToggle = GObject.registerClass(
class RadioMicToggle extends QuickMenuToggle {
    _init() {
        super._init({title: 'Radio Mic', subtitle: 'Headphones only',
            iconName: 'microphone-sensitivity-muted-symbolic', toggleMode: false});
        this._busy = false;
        this._dead = false;
        this._signature = null;
        this.menu.setHeader('audio-x-generic-symbolic', 'Radio Mic',
            'Off keeps music in your headphones');
        this._apps = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._apps);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('Headphones only — stop sharing music', () => this._request('off'));
        this.menu.addAction('Open Radio Mic website', () =>
            Gio.AppInfo.launch_default_for_uri('http://127.0.0.1:7866', null));
        this.connect('clicked', () => this._request(this.checked ? 'off' : 'on'));
        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this.refresh();
        });
        this.refresh();
        this._poll = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT_IDLE, 3, () => {
            this.refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    refresh() {
        if (!this._busy)
            this._request('status');
    }

    _request(command, app = null) {
        if (this._busy || this._dead)
            return;
        this._busy = true;
        const argv = ['/usr/bin/python3', CLIENT, command];
        if (app)
            argv.push(app);
        try {
            const proc = Gio.Subprocess.new(argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            proc.communicate_utf8_async(null, null, (process, result) => {
                if (this._dead)
                    return;
                this._busy = false;
                try {
                    const [, text] = process.communicate_utf8_finish(result);
                    const state = JSON.parse(text);
                    if (!process.get_successful()) {
                        this.subtitle = state.error || 'Unavailable';
                        if (command !== 'status')
                            Main.notify('Radio Mic', this.subtitle);
                        return;
                    }
                    this._showState(state);
                } catch (error) {
                    console.error(`Radio Mic: ${error.message}`);
                    this.subtitle = 'Unavailable';
                }
            });
        } catch (error) {
            this._busy = false;
            this.subtitle = 'Unavailable';
            console.error(`Radio Mic: ${error.message}`);
        }
    }

    _showState(state) {
        this.checked = state.enabled;
        this.subtitle = state.error || (state.enabled ?
            (state.sending ? 'Sharing music' : 'Waiting for playback') : 'Headphones only');
        this.iconName = state.enabled ? 'microphone-sensitivity-high-symbolic' :
            'microphone-sensitivity-muted-symbolic';
        const signature = JSON.stringify([state.apps, state.selected]);
        if (signature === this._signature)
            return;
        this._signature = signature;
        this._apps.removeAll();
        const players = state.apps.slice();
        if (state.selected && !players.some(player => player.key === state.selected))
            players.push({key: state.selected, name: `${state.selected} (waiting)`});
        for (const player of players) {
            const item = new PopupMenu.PopupMenuItem(player.name);
            item.setOrnament(player.key === state.selected ?
                PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE);
            item.connect('activate', () => this._request('select', player.key));
            this._apps.addMenuItem(item);
        }
        if (!players.length)
            this._apps.addMenuItem(new PopupMenu.PopupMenuItem('Play audio in an app first',
                {reactive: false}));
    }

    destroy() {
        this._dead = true;
        GLib.source_remove(this._poll);
        super.destroy();
    }
});
