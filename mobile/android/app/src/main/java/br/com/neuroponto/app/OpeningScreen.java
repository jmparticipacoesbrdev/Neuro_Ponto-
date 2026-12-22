package br.com.neuroponto.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.os.SystemClock;
import android.view.ViewGroup;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.core.content.ContextCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.WebViewListener;

/** Abertura animada (www/splash.html): cobre o site até ele aparecer pronto por baixo. */
final class OpeningScreen {

    /** Tempo da animação do logo; o site rápido não a corta no meio. */
    private static final long MIN_VISIBLE_MS = 2600;
    /** Em sequência de páginas (erro, redirecionamento), espera a última. */
    private static final long SETTLE_MS = 200;
    private static final long MAX_VISIBLE_MS = 60_000;

    private final WebView view;
    private long shownAt = 0; // 0 = a animação ainda não apareceu
    private long page = 0;
    private long readyPage = -1;
    private boolean closing = false;

    static void show(Activity activity, Bridge bridge) {
        new OpeningScreen(activity, bridge);
    }

    @SuppressLint("ClickableViewAccessibility")
    private OpeningScreen(Activity activity, Bridge bridge) {
        view = new WebView(activity);
        view.setBackgroundColor(ContextCompat.getColor(activity, R.color.splash_navy));
        view.setVerticalScrollBarEnabled(false);
        view.getSettings().setTextZoom(100); // o desenho já se ajusta à tela
        view.setOnTouchListener((v, event) -> true); // o toque não passa para o site
        view.setWebViewClient(
            new WebViewClient() {
                @Override
                public void onPageCommitVisible(WebView webView, String url) {
                    shownAt = SystemClock.uptimeMillis();
                    closeWhenDone();
                }

                @Override
                public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                    remove();
                    return true;
                }
            }
        );
        activity.addContentView(
            view,
            new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        );
        view.loadUrl("file:///android_asset/public/splash.html");

        bridge.addWebViewListener(
            new WebViewListener() {
                @Override
                public void onPageStarted(WebView site) {
                    page++;
                }

                @Override
                public void onPageLoaded(WebView site) {
                    long loaded = page;
                    site.postVisualStateCallback(
                        loaded,
                        new WebView.VisualStateCallback() {
                            @Override
                            public void onComplete(long requestId) {
                                readyPage = requestId;
                                closeWhenDone();
                            }
                        }
                    );
                }
            }
        );
        view.postDelayed(this::close, MAX_VISIBLE_MS);
    }

    /** Sai quando o site está pronto e a animação já apareceu por inteiro. */
    private void closeWhenDone() {
        if (shownAt == 0 || readyPage != page) return;
        long loaded = page;
        long rest = shownAt + MIN_VISIBLE_MS - SystemClock.uptimeMillis();
        view.postDelayed(
            () -> {
                if (loaded == page) close();
            },
            Math.max(SETTLE_MS, rest)
        );
    }

    private void close() {
        if (closing) return;
        closing = true;
        view.animate().alpha(0f).scaleX(1.06f).scaleY(1.06f).setDuration(380).withEndAction(this::remove).start();
    }

    private void remove() {
        closing = true;
        if (!(view.getParent() instanceof ViewGroup)) return;
        ((ViewGroup) view.getParent()).removeView(view);
        view.destroy();
    }
}
