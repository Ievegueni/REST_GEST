package ao.comunica.restgest.pulseiras;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.IBinder;
import android.os.Parcel;
import android.util.Base64;
import android.webkit.JavascriptInterface;

/**
 * Impressora térmica integrada dos terminais com o serviço NYX (net.nyx.printerservice), sem o ecrã
 * de "Imprimir" do Android. A página chama window.RestoGestPrinter.printImage(png em base64).
 *
 * Imprime como o serviço faz quando se imprime pelo Android (que sai certo): UMA imagem por talão,
 * alinhada ao centro, sem avanço de papel no fim. Partir o talão em fatias ou avançar o papel
 * fazia a impressora recolher o fim do talão para dentro.
 *
 * O serviço não tem SDK público: chamadas feitas directamente ao Binder. Números lidos do
 * onTransact do serviço (versão instalada no MIRAY, 2026-12):
 *   11 = printBitmap(Bitmap, int tipo, int alinhamento 0/1/2 = esquerda/centro/direita)
 *    6 = paperOut(int pontos)  — avança o papel para se poder rasgar
 */
public class NyxPrinter {
    private static final String PKG = "net.nyx.printerservice";
    private static final String ACTION = "net.nyx.printerservice.IPrinterService";
    private static final String DESCRIPTOR = "net.nyx.printerservice.print.IPrinterService";
    private static final int TX_PRINT_BITMAP = 11;
    private static final int TX_PAPER_OUT = 6;
    private static final int ALIGN_CENTER = 1;

    private volatile IBinder binder;

    /** true se o terminal tem o serviço da impressora. */
    public boolean bind(Context ctx) {
        Intent i = new Intent(ACTION).setPackage(PKG);
        return ctx.bindService(i, new ServiceConnection() {
            @Override public void onServiceConnected(ComponentName n, IBinder b) { binder = b; }
            @Override public void onServiceDisconnected(ComponentName n) { binder = null; }
        }, Context.BIND_AUTO_CREATE);
    }

    @JavascriptInterface
    public synchronized String printImage(String base64Png, int feedDots) {
        IBinder b = binder;
        if (b == null) return "impressora indisponível";
        try {
            byte[] png = Base64.decode(base64Png, Base64.DEFAULT);
            Bitmap img = BitmapFactory.decodeByteArray(png, 0, png.length);
            if (img == null) return "imagem inválida";
            // imagens grandes passam por memória partilhada (Bitmap.writeToParcel), sem limite do Binder
            int r = call(b, TX_PRINT_BITMAP, img, 0, ALIGN_CENTER);
            if (r < 0) return "erro da impressora (" + r + ")";
            if (feedDots > 0) call(b, TX_PAPER_OUT, null, feedDots);
            return "ok";
        } catch (Exception e) {
            return "erro: " + e.getMessage();
        }
    }

    /** transact com um Bitmap opcional seguido de inteiros; devolve o int da resposta. */
    private static int call(IBinder b, int code, Bitmap bitmap, int... ints) throws Exception {
        Parcel data = Parcel.obtain();
        Parcel reply = Parcel.obtain();
        try {
            data.writeInterfaceToken(DESCRIPTOR);
            if (bitmap != null) {
                data.writeInt(1); // Parcelable presente
                bitmap.writeToParcel(data, 0);
            }
            for (int v : ints) data.writeInt(v);
            b.transact(code, data, reply, 0);
            reply.readException();
            return reply.readInt();
        } finally {
            data.recycle();
            reply.recycle();
        }
    }
}
