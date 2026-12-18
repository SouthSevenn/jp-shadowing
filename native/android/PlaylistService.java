package io.github.southsevenn.jpshadowing;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import java.util.List;
import java.util.Locale;

/**
 * 循环播放: reads a list of sentences one after another, round and round, as a
 * foreground service, so it goes on with the screen off or in another app.
 * The page sends the list and the commands through PlaylistPlugin and hears
 * back through Listener. Everything here runs on the main thread.
 */
public class PlaylistService extends Service implements TextToSpeech.OnInitListener, AudioManager.OnAudioFocusChangeListener {

    static final String ACTION_PLAY = "io.github.southsevenn.jpshadowing.playlist.PLAY";
    static final String ACTION_PAUSE = "io.github.southsevenn.jpshadowing.playlist.PAUSE";
    static final String ACTION_RESUME = "io.github.southsevenn.jpshadowing.playlist.RESUME";
    static final String ACTION_NEXT = "io.github.southsevenn.jpshadowing.playlist.NEXT";
    static final String ACTION_STOP = "io.github.southsevenn.jpshadowing.playlist.STOP";

    private static final String CHANNEL = "playlist";
    private static final int NOTE_ID = 1207;
    private static final long WAKE_MS = 10 * 60 * 1000L; // renewed at every reading

    /** One reading: the text, its language, and the pause after it. k is the sentence it belongs to. */
    static final class Step {

        final String text, lang, label, detail;
        final float rate, gapFactor;
        final long gapMs;
        final int k;

        Step(String text, String lang, String label, String detail, float rate, long gapMs, float gapFactor, int k) {
            this.text = text;
            this.lang = lang;
            this.label = label;
            this.detail = detail;
            this.rate = rate;
            this.gapMs = gapMs;
            this.gapFactor = gapFactor;
            this.k = k;
        }
    }

    static final class Plan {

        final String title, session, mode;
        final List<Step> steps;
        final int from;

        Plan(String title, String session, String mode, List<Step> steps, int from) {
            this.title = title;
            this.session = session;
            this.mode = mode;
            this.steps = steps;
            this.from = from;
        }
    }

    interface Listener {
        void onPlaylist(String status, int step, String session, String note);
    }

    static volatile Listener listener;
    static volatile PlaylistService instance;
    static volatile Plan pending; // handed over by the plugin with ACTION_PLAY
    static volatile String status = "stopped"; // playing, paused or stopped
    static volatile int lastStep = 0;
    static volatile String session = "";

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable advance = this::nextStep;
    private final AudioAttributes attrs = new AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build();

    private TextToSpeech tts;
    private boolean ready = false;
    private Plan plan;
    private int cur = 0;
    private int gen = 0;
    private String waitingFor = null; // the utterance being read
    private long startedAt = 0;
    private int fails = 0;
    private boolean noChinese = false;
    private boolean repeatOne = false; // 单曲循环: the same sentence again and again
    private boolean pausedByFocus = false;
    private long focusPauses = 0;
    private long focusWindow = 0;
    private PowerManager.WakeLock wake;
    private AudioManager audio;
    private AudioFocusRequest focus;

    static void command(String cmd, Integer step, String value) {
        PlaylistService s = instance;
        if (s == null) return;
        s.main.post(() -> {
            switch (cmd) {
                case "pause":
                    s.pause(null);
                    break;
                case "resume":
                    s.resume();
                    break;
                case "seek":
                    if (step != null) s.play(step);
                    break;
                case "stop":
                    s.shutdown();
                    break;
                case "mode":
                    s.repeatOne = "one".equals(value);
                    break;
                default:
                    break;
            }
        });
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        audio = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jpshadowing:playlist");
        wake.setReferenceCounted(false);
        NotificationChannel ch = new NotificationChannel(CHANNEL, "循环播放", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("循环播放句子时显示，可以在这里暂停、下一句、停止");
        ch.setShowBadge(false);
        getSystemService(NotificationManager.class).createNotificationChannel(ch);
        tts = new TextToSpeech(this, this);
        tts.setAudioAttributes(attrs);
        tts.setOnUtteranceProgressListener(
            new UtteranceProgressListener() {
                @Override
                public void onStart(String id) {
                    main.post(() -> {
                        if (id.equals(waitingFor)) startedAt = SystemClock.elapsedRealtime();
                    });
                }

                @Override
                public void onDone(String id) {
                    main.post(() -> spoken(id, true));
                }

                @Override
                public void onError(String id) {
                    main.post(() -> spoken(id, false));
                }
            }
        );
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String a = intent == null ? null : intent.getAction();
        if (ACTION_PLAY.equals(a)) {
            Plan p = pending;
            pending = null;
            if (p != null && !p.steps.isEmpty()) {
                plan = p;
                session = p.session;
                repeatOne = "one".equals(p.mode);
                noChinese = false;
                fails = 0;
                cur = Math.max(0, Math.min(p.from, p.steps.size() - 1));
                status = "playing";
            }
            // Started with startForegroundService: it has to go to the foreground now, even to stop.
            if (!goForeground() || plan == null) {
                shutdown();
                return START_NOT_STICKY;
            }
            play(cur);
        } else if (ACTION_PAUSE.equals(a)) pause(null);
        else if (ACTION_RESUME.equals(a)) resume();
        else if (ACTION_NEXT.equals(a)) {
            if (plan != null) play(sentenceStart(plan.steps.get(cur).k + 1));
        } else if (ACTION_STOP.equals(a) || plan == null) shutdown();
        return START_NOT_STICKY;
    }

    @Override
    public void onInit(int result) {
        main.post(() -> {
            ready = result == TextToSpeech.SUCCESS;
            if (plan == null) return;
            if (!ready) pause("手机的语音引擎没准备好。去「导入·设置」看看日语语音。");
            else if ("playing".equals(status)) speakStep(cur);
        });
    }

    private boolean goForeground() {
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTE_ID, buildNote(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            else startForeground(NOTE_ID, buildNote());
            return true;
        } catch (Exception e) {
            report("后台播放开不了：" + e.getMessage());
            return false;
        }
    }

    private void play(int k) {
        if (plan == null) return;
        main.removeCallbacks(advance);
        cur = Math.max(0, Math.min(k, plan.steps.size() - 1));
        lastStep = cur;
        if (!takeFocus()) {
            pause("别的 App 正在用声音（比如通话），等它结束再点继续。");
            return;
        }
        status = "playing";
        pausedByFocus = false;
        if (ready) speakStep(cur);
        else {
            report(null);
            updateNote();
        }
    }

    private void speakStep(int k) {
        main.removeCallbacks(advance);
        cur = k;
        lastStep = k;
        Step s = plan.steps.get(k);
        wake.acquire(WAKE_MS);
        int lr = tts.setLanguage(Locale.forLanguageTag(s.lang));
        if (lr == TextToSpeech.LANG_MISSING_DATA || lr == TextToSpeech.LANG_NOT_SUPPORTED) {
            if (s.lang.startsWith("zh")) {
                // No Chinese voice: read only the Japanese.
                waitingFor = null;
                String note = noChinese ? null : "这台手机没有中文语音，只读日语。";
                noChinese = true;
                report(note);
                main.post(advance);
                return;
            }
            pause("没找到日语语音。去「导入·设置」看看。");
            return;
        }
        tts.setSpeechRate(s.rate);
        String id = "pl" + (++gen);
        waitingFor = id;
        startedAt = SystemClock.elapsedRealtime();
        int r = tts.speak(s.text, TextToSpeech.QUEUE_FLUSH, new Bundle(), id);
        report(null);
        updateNote();
        if (r != TextToSpeech.SUCCESS) main.post(() -> spoken(id, false));
    }

    private void spoken(String id, boolean ok) {
        if (plan == null || !id.equals(waitingFor) || !"playing".equals(status)) return;
        waitingFor = null;
        Step s = plan.steps.get(cur);
        if (ok) fails = 0;
        else if (++fails >= 3) {
            pause("朗读出错了。点继续再试，或者去「导入·设置」看看日语语音。");
            return;
        }
        long took = SystemClock.elapsedRealtime() - startedAt;
        long gap = ok ? Math.max(s.gapMs, (long) (took * s.gapFactor)) : 500;
        main.postDelayed(advance, gap);
    }

    private void nextStep() {
        if (plan == null || !"playing".equals(status)) return;
        int k = plan.steps.get(cur).k;
        int next = cur + 1;
        if (repeatOne && (next >= plan.steps.size() || plan.steps.get(next).k != k)) next = sentenceStart(k);
        speakStep(next % plan.steps.size());
    }

    /** The first step of sentence k, round the list. */
    private int sentenceStart(int k) {
        int n = plan.steps.get(plan.steps.size() - 1).k + 1;
        int want = ((k % n) + n) % n;
        for (int i = 0; i < plan.steps.size(); i++) if (plan.steps.get(i).k == want) return i;
        return 0;
    }

    private void pause(String note) {
        if (plan == null) return;
        main.removeCallbacks(advance);
        waitingFor = null;
        if (tts != null) tts.stop();
        status = "paused";
        if (wake.isHeld()) wake.release();
        report(note);
        updateNote();
    }

    private void resume() {
        if (plan != null) play(cur);
    }

    private void shutdown() {
        main.removeCallbacks(advance);
        waitingFor = null;
        if (tts != null) tts.stop();
        String was = session;
        plan = null;
        status = "stopped";
        Listener l = listener;
        if (l != null) l.onPlaylist("stopped", lastStep, was, null);
        if (focus != null) audio.abandonAudioFocusRequest(focus);
        if (wake.isHeld()) wake.release();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        main.removeCallbacksAndMessages(null);
        if (tts != null) {
            tts.stop();
            tts.shutdown();
        }
        if (focus != null) audio.abandonAudioFocusRequest(focus);
        if (wake.isHeld()) wake.release();
        if (!"stopped".equals(status)) {
            status = "stopped";
            Listener l = listener;
            if (l != null) l.onPlaylist("stopped", lastStep, session, null);
        }
        instance = null;
        super.onDestroy();
    }

    // ----- audio focus: other sound (a call, music, a video) pauses the reading

    private boolean takeFocus() {
        if (focus == null) {
            focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(attrs)
                .setOnAudioFocusChangeListener(this, main)
                .build();
        }
        return audio.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
    }

    @Override
    public void onAudioFocusChange(int change) {
        if (plan == null) return;
        if (change == AudioManager.AUDIOFOCUS_LOSS) {
            pausedByFocus = false;
            if ("playing".equals(status)) pause("别的 App 开始放声音了，先暂停。");
        } else if (change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            if ("playing".equals(status)) {
                // A call or a short sound: go on when it is over, unless this keeps happening.
                long now = SystemClock.elapsedRealtime();
                if (now - focusWindow > 20000) {
                    focusWindow = now;
                    focusPauses = 0;
                }
                focusPauses++;
                pause(null);
                pausedByFocus = focusPauses < 4;
            }
        } else if (change == AudioManager.AUDIOFOCUS_GAIN) {
            if (pausedByFocus && "paused".equals(status)) play(cur);
            pausedByFocus = false;
        }
        // AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK: keep reading; the system turns it down.
    }

    // ----- what the page and the notification show

    private void report(String note) {
        Listener l = listener;
        if (l != null) l.onPlaylist(status, cur, session, note);
    }

    private void updateNote() {
        if (plan == null) return;
        try {
            getSystemService(NotificationManager.class).notify(NOTE_ID, buildNote());
        } catch (Exception e) {
            // no permission to show notifications: it plays all the same
        }
    }

    private PendingIntent action(String a) {
        Intent i = new Intent(this, PlaylistService.class).setAction(a);
        return PendingIntent.getService(this, a.hashCode(), i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private Notification buildNote() {
        boolean playing = "playing".equals(status);
        Step s = plan == null ? null : plan.steps.get(Math.min(cur, plan.steps.size() - 1));
        String title = (plan == null ? "循环播放" : plan.title) + (playing ? "" : " · 已暂停");
        String text = s == null ? "准备中…" : s.label;
        Icon icon = Icon.createWithResource(this, R.drawable.ic_stat_playlist);
        Notification.Builder b = new Notification.Builder(this, CHANNEL)
            .setSmallIcon(icon)
            .setContentTitle(title)
            .setContentText(s == null ? text : s.detail.split("\n")[0])
            .setSubText(text)
            .setStyle(new Notification.BigTextStyle().bigText(s == null ? text : s.detail))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(new Notification.Action.Builder(icon, playing ? "暂停" : "继续", action(playing ? ACTION_PAUSE : ACTION_RESUME)).build())
            .addAction(new Notification.Action.Builder(icon, "下一句", action(ACTION_NEXT)).build())
            .addAction(new Notification.Action.Builder(icon, "停止", action(ACTION_STOP)).build());
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (open != null) {
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
            b.setContentIntent(PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        }
        if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return b.build();
    }
}
