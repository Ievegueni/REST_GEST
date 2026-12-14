package ao.comunica.restgest.pulseiras;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;

/**
 * Pulseiras no telemóvel do bar/caixa: WebView em ecrã inteiro no /pulseiras, com a câmara
 * autorizada para ler o QR das pulseiras. Voltar navega para trás; na primeira página pergunta
 * se quer mudar o endereço ou sair.
 */
public class MainActivity extends Activity {
    private static final String PREFS = "pulseiras";
    private static final String KEY_URL = "url";
    private static final long RETRY_MS = 10_000;
    private static final int CAMERA_REQUEST = 1;

    private WebView web;
    private final Handler handler = new Handler(Looper.getMainLooper());
    /** pedido de câmara da página à espera da autorização do Android */
    private PermissionRequest pending;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // vídeo da câmara arranca sozinho
        CookieManager.getInstance().setAcceptCookie(true);
        web.clearCache(true); // depois de um deploy abre sempre a versão nova
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                // telemóvel sem rede (wifi da praia): tenta outra vez
                if (req.isForMainFrame()) handler.postDelayed(MainActivity.this::load, RETRY_MS);
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                CookieManager.getInstance().flush(); // sessão sobrevive a fechar a app
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest req) {
                runOnUiThread(() -> onCameraRequest(req));
            }
        });
        setContentView(web);

        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[] {Manifest.permission.CAMERA}, CAMERA_REQUEST);
        if (url().isEmpty()) askUrl();
        else load();
    }

    /** Só a câmara e só para o endereço configurado (nunca para outras páginas). */
    private void onCameraRequest(PermissionRequest req) {
        boolean ownSite = sameOrigin(req.getOrigin(), Uri.parse(url()));
        boolean video = false;
        for (String r : req.getResources())
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) video = true;
        if (!ownSite || !video) {
            req.deny();
            return;
        }
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            req.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        } else {
            pending = req;
            requestPermissions(new String[] {Manifest.permission.CAMERA}, CAMERA_REQUEST);
        }
    }

    private static boolean sameOrigin(Uri a, Uri b) {
        return a != null && b != null
                && String.valueOf(a.getScheme()).equalsIgnoreCase(String.valueOf(b.getScheme()))
                && String.valueOf(a.getHost()).equalsIgnoreCase(String.valueOf(b.getHost()))
                && a.getPort() == b.getPort();
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        if (code != CAMERA_REQUEST || pending == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED)
            pending.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        else pending.deny();
        pending = null;
    }

    private String url() {
        return getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_URL, "");
    }

    private void load() {
        handler.removeCallbacksAndMessages(null);
        if (!url().isEmpty()) web.loadUrl(url());
    }

    private void askUrl() {
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint(R.string.url_hint);
        input.setText(url());
        new AlertDialog.Builder(this)
                .setTitle(R.string.url_title)
                .setView(input)
                .setPositiveButton(R.string.save, (d, w) -> {
                    String u = input.getText().toString().trim();
                    if (!u.isEmpty() && !u.contains("://")) u = "https://" + u;
                    getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_URL, u).apply();
                    load();
                })
                .show();
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) {
            web.goBack();
            return;
        }
        new AlertDialog.Builder(this)
                .setItems(new CharSequence[] {getString(R.string.change_url), getString(R.string.exit)},
                        (d, which) -> {
                            if (which == 0) askUrl();
                            else finish();
                        })
                .setNegativeButton(R.string.cancel, null)
                .show();
    }
}
