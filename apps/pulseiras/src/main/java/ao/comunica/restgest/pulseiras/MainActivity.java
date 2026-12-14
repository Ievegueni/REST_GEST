package ao.comunica.restgest.pulseiras;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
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
 * Terminal das pulseiras: WebView em ecrã inteiro só no /terminal-pulseiras do servidor configurado
 * (sem menu nem resto da plataforma). Lê pulseiras NFC (número do chip) e entrega-o à página no
 * evento "wristband-scan"; a câmara (QR) só é autorizada para o próprio servidor.
 */
public class MainActivity extends Activity implements NfcAdapter.ReaderCallback {
    private static final String PREFS = "pulseiras";
    private static final String KEY_SERVER = "server";
    private static final String PATH = "/terminal-pulseiras";
    private static final long RETRY_MS = 10_000;
    private static final int CAMERA_REQUEST = 1;
    private static final int NFC_FLAGS = NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B
            | NfcAdapter.FLAG_READER_NFC_F | NfcAdapter.FLAG_READER_NFC_V
            | NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK | NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS;

    private WebView web;
    private NfcAdapter nfc;
    private final Handler handler = new Handler(Looper.getMainLooper());
    /** pedido de câmara da página à espera da autorização do Android */
    private PermissionRequest pending;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // ao sol: brilho no máximo enquanto a app está aberta (o sistema repõe ao sair)
        WindowManager.LayoutParams lp = getWindow().getAttributes();
        lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_FULL;
        getWindow().setAttributes(lp);
        nfc = NfcAdapter.getDefaultAdapter(this);

        web = new WebView(this);
        web.setBackgroundColor(0xFF05070B); // tema escuro do terminal, sem clarão branco ao abrir
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // vídeo da câmara arranca sozinho
        // a página sabe que está na app (mostra o aviso NFC e liga a câmara só a pedido)
        s.setUserAgentString(s.getUserAgentString() + " RestoGestPulseiras/" + BuildConfig.VERSION_NAME);
        CookieManager.getInstance().setAcceptCookie(true);
        web.clearCache(true); // depois de um deploy abre sempre a versão nova
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                // nunca sai do servidor configurado
                return !sameOrigin(req.getUrl(), Uri.parse(server()));
            }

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
        // impressora térmica integrada: a página imprime os talões sem o ecrã de "Imprimir"
        NyxPrinter printer = new NyxPrinter();
        if (printer.bind(this)) web.addJavascriptInterface(printer, "RestoGestPrinter");
        setContentView(web);

        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[] {Manifest.permission.CAMERA}, CAMERA_REQUEST);
        if (server().isEmpty()) askServer();
        else load();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (nfc != null) nfc.enableReaderMode(this, this, NFC_FLAGS, null);
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (nfc != null) nfc.disableReaderMode(this);
        // a sessão roda o cookie a cada renovação: grava-o já, senão se o Android fechar a app
        // em segundo plano reabre com o cookie antigo (já revogado) e a sessão cai
        CookieManager.getInstance().flush();
    }

    /** Pulseira NFC encostada: o número do chip (hex) é o código da pulseira. */
    @Override
    public void onTagDiscovered(Tag tag) {
        StringBuilder hex = new StringBuilder();
        for (byte b : tag.getId()) hex.append(String.format("%02X", b));
        String code = hex.toString();
        runOnUiThread(() -> web.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('wristband-scan',{detail:'" + code + "'}))",
                null));
    }

    /** Só a câmara e só para o servidor configurado (nunca para outras páginas). */
    private void onCameraRequest(PermissionRequest req) {
        boolean ownSite = sameOrigin(req.getOrigin(), Uri.parse(server()));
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

    /** Servidor (esquema + domínio + porta), ex.: https://restgest.ao */
    private String server() {
        return getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_SERVER, "");
    }

    private void load() {
        handler.removeCallbacksAndMessages(null);
        if (!server().isEmpty()) web.loadUrl(server() + PATH);
    }

    private void askServer() {
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint(R.string.url_hint);
        input.setText(server());
        new AlertDialog.Builder(this)
                .setTitle(R.string.url_title)
                .setView(input)
                .setPositiveButton(R.string.save, (d, w) -> {
                    String u = input.getText().toString().trim();
                    if (!u.isEmpty() && !u.contains("://")) u = "https://" + u;
                    Uri p = Uri.parse(u);
                    // só o servidor: o caminho é sempre o do terminal
                    String origin = p.getHost() == null ? ""
                            : p.getScheme() + "://" + p.getHost() + (p.getPort() > 0 ? ":" + p.getPort() : "");
                    getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_SERVER, origin).apply();
                    load();
                })
                .show();
    }

    @Override
    public void onBackPressed() {
        new AlertDialog.Builder(this)
                .setItems(new CharSequence[] {getString(R.string.change_url), getString(R.string.exit)},
                        (d, which) -> {
                            if (which == 0) askServer();
                            else finish();
                        })
                .setNegativeButton(R.string.cancel, null)
                .show();
    }
}
