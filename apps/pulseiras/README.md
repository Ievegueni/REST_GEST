# App Android — Pulseiras

WebView em ecrã inteiro para o `/pulseiras` (cobrar no bar, caixa das pulseiras), com a câmara
autorizada para ler o QR. A câmara só é dada ao endereço configurado. O ecrã não se apaga.

## Compilar
```
cd apps/pulseiras
./gradlew assembleDebug      # → build/outputs/apk/debug/restgest-pulseiras-debug.apk
```
Precisa do Android SDK (Android Studio) e JDK 17+. `local.properties` com `sdk.dir=…` se o SDK não estiver em `ANDROID_HOME`.

## Instalar no telemóvel
1. Por cabo: `adb install -r restgest-pulseiras-debug.apk` (depuração USB ligada nas opções de programador).
   Ou copiar a APK para o telemóvel e abri-la (permitir "instalar apps desconhecidas").
2. Abrir **RestoGest Pulseiras**, escrever o endereço (ex.: `https://<domínio>/pulseiras`) e entrar
   com um utilizador do perfil **Bar** (só cobra) ou **Caixa** (activa, carrega, reembolsa).
3. Autorizar a câmara ("Enquanto uso a app").

O endereço tem de ser **https** (a câmara no browser só funciona em https ou localhost).
Voltar na primeira página: mudar o endereço ou sair.

## Notas
- Sem rede não se cobra: a página mostra o erro e o pedido pode ser repetido sem cobrar duas vezes.
- Leitores de QR USB/Bluetooth funcionam como teclado: com o campo "Código" seleccionado, lêem e carregam Enter.
- A folha de QR (PDF) descarrega-se num computador: a WebView não guarda downloads.
- APK assinada com a chave de debug: chega para instalar à mão. Para a Play Store, criar uma chave de release.
