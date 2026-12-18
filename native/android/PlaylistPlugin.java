package io.github.southsevenn.jpshadowing;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;

/**
 * 循环播放 for the page (js/player.js through native/bridge.js): start hands a
 * list of readings to PlaylistService, command steers it, and the "playlist"
 * event reports what it is reading. MainActivity registers it.
 */
@CapacitorPlugin(name = "Playlist", permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) })
public class PlaylistPlugin extends Plugin implements PlaylistService.Listener {

    @Override
    public void load() {
        PlaylistService.listener = this;
    }

    @Override
    protected void handleOnDestroy() {
        if (PlaylistService.listener == this) PlaylistService.listener = null;
    }

    @PluginMethod
    public void start(PluginCall call) {
        // The notification holds the pause and stop buttons; Android 13+ asks before showing it.
        if (Build.VERSION.SDK_INT >= 33) {
            PermissionState p = getPermissionState("notifications");
            if (p == PermissionState.PROMPT || p == PermissionState.PROMPT_WITH_RATIONALE) {
                requestPermissionForAlias("notifications", call, "afterNotificationPermission");
                return;
            }
        }
        begin(call);
    }

    @PermissionCallback
    private void afterNotificationPermission(PluginCall call) {
        begin(call); // plays either way; without the permission the notification is just not shown
    }

    private void begin(PluginCall call) {
        JSArray arr = call.getArray("steps");
        List<PlaylistService.Step> steps = new ArrayList<>();
        try {
            for (int i = 0; arr != null && i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                steps.add(
                    new PlaylistService.Step(
                        o.optString("text", ""),
                        o.optString("lang", "ja-JP"),
                        o.optString("label", ""),
                        o.optString("detail", ""),
                        (float) o.optDouble("rate", 1),
                        o.optLong("gapMs", 1000),
                        (float) o.optDouble("gapFactor", 0),
                        o.optInt("k", i)
                    )
                );
            }
        } catch (Exception e) {
            call.reject("播放列表读不了：" + e.getMessage());
            return;
        }
        if (steps.isEmpty()) {
            call.reject("没有要播放的句子");
            return;
        }
        PlaylistService.pending = new PlaylistService.Plan(
            call.getString("title", "循环播放"),
            call.getString("session", ""),
            call.getString("mode", "list"),
            steps,
            call.getInt("from", 0)
        );
        try {
            getContext().startForegroundService(new Intent(getContext(), PlaylistService.class).setAction(PlaylistService.ACTION_PLAY));
        } catch (Exception e) {
            call.reject("后台播放开不了：" + e.getMessage());
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void command(PluginCall call) {
        PlaylistService.command(call.getString("cmd", ""), call.getInt("step"), call.getString("value"));
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        boolean on = PlaylistService.instance != null;
        JSObject r = new JSObject();
        r.put("status", on ? PlaylistService.status : "stopped");
        r.put("step", PlaylistService.lastStep);
        r.put("session", PlaylistService.session);
        call.resolve(r);
    }

    @Override
    public void onPlaylist(String status, int step, String session, String note) {
        JSObject d = new JSObject();
        d.put("status", status);
        d.put("step", step);
        d.put("session", session);
        if (note != null) d.put("note", note);
        notifyListeners("playlist", d);
    }
}
