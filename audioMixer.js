// Per-application output volume and mute controls in GNOME Quick Settings.
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';
import {QuickMenuToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';

function addStreamRow(section, stream, maximum) {
    const item = new PopupMenu.PopupBaseMenuItem({activate: false});
    const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
    const header = new St.BoxLayout({x_expand: true});
    header.add_child(new St.Label({text: stream.get_name() || stream.get_description(),
        x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
    const mute = new St.Button({style_class: 'icon-button', can_focus: true,
        accessible_name: `Mute ${stream.get_name()}`});
    const icon = new St.Icon({icon_name: 'audio-volume-high-symbolic',
        style_class: 'popup-menu-icon'});
    mute.set_child(icon);
    mute.connect('clicked', () => stream.change_is_muted(!stream.is_muted));
    header.add_child(mute);
    box.add_child(header);
    const slider = new Slider.Slider(Math.min(stream.volume / maximum, 1));
    slider.accessible_name = `${stream.get_name()} volume`;
    box.add_child(slider);
    item.add_child(box);
    let updating = false;
    const update = () => {
        updating = true;
        slider.value = Math.min(stream.volume / maximum, 1);
        icon.icon_name = stream.is_muted ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic';
        mute.accessible_name = `${stream.is_muted ? 'Unmute' : 'Mute'} ${stream.get_name()}`;
        updating = false;
    };
    slider.connect('notify::value', () => {
        if (!updating) {
            stream.volume = Math.round(slider.value * maximum);
            stream.push_volume();
        }
    });
    const volumeId = stream.connect('notify::volume', update);
    const muteId = stream.connect('notify::is-muted', update);
    item.connect('destroy', () => {
        stream.disconnect(volumeId);
        stream.disconnect(muteId);
    });
    update();
    section.addMenuItem(item);
}

export const AudioMixerToggle = GObject.registerClass(
class AudioMixerToggle extends QuickMenuToggle {
    _init() {
        super._init({title: 'Audio Mixer', subtitle: 'App volumes',
            iconName: 'multimedia-volume-control-symbolic', toggleMode: false});
        this._control = Volume.getMixerControl();
        this.menu.setHeader('multimedia-volume-control-symbolic', 'Audio Mixer',
            'Adjust each playing app separately');
        this._section = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._section);
        this.connect('clicked', () => this.menu.toggle());
        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._rebuild();
        });
        this._added = this._control.connect('stream-added', () => {
            if (this.menu.isOpen)
                this._rebuild();
        });
        this._removed = this._control.connect('stream-removed', () => {
            if (this.menu.isOpen)
                this._rebuild();
        });
    }

    _rebuild() {
        this._section.removeAll();
        const streams = this._control.get_sink_inputs().filter(stream => {
            const name = stream.get_name() || '';
            return !name.startsWith('RadioMic') && !name.startsWith('speech-dispatcher');
        });
        for (const stream of streams)
            addStreamRow(this._section, stream, this._control.get_vol_max_norm());
        if (!streams.length)
            this._section.addMenuItem(new PopupMenu.PopupMenuItem('No apps playing audio',
                {reactive: false}));
    }

    destroy() {
        this._control.disconnect(this._added);
        this._control.disconnect(this._removed);
        super.destroy();
    }
});
