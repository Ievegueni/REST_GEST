# App Android — Pulseiras (terminal)

Terminal só das pulseiras: abre sempre o `/terminal-pulseiras` do servidor configurado — sem menu
nem resto da plataforma. Lê a pulseira por **NFC** (nativo: o número do chip é o código), **QR**
(câmara, liga a pedido) ou código escrito/leitor USB, e mostra os artigos para cobrar. A Caixa
(activar, carregar, reembolsar, registar pulseira NFC nova) só aparece a quem tem `wristbands.manage`.
A câmara só é dada ao próprio servidor e a app não navega para fora dele. O ecrã não se apaga.

## Compilar
```
cd apps/pulseiras
./gradlew assembleDebug      # → build/outputs/apk/debug/restgest-pulseiras-debug.apk
```
Precisa do Android SDK (Android Studio) e JDK 17+. `local.properties` com `sdk.dir=…` se o SDK não estiver em `ANDROID_HOME`.

## Instalar no telemóvel
1. Por cabo: `adb install -r restgest-pulseiras-debug.apk` (depuração USB ligada nas opções de programador).
   Ou copiar a APK para o telemóvel e abri-la (permitir "instalar apps desconhecidas").
2. Abrir **Pulseiras**, escrever o servidor (ex.: `https://<domínio>`) e entrar
   com um utilizador do perfil **Bar** (só cobra) ou **Caixa** (activa, carrega, reembolsa).
3. Autorizar a câmara ("Enquanto uso a app").

O endereço tem de ser **https** (a câmara no browser só funciona em https ou localhost).
Voltar: mudar o servidor ou sair.

Teste por cabo: `adb reverse tcp:5173 tcp:5173` e servidor `http://localhost:5173` (http só é aceite em localhost).

## Notas
- Sem rede não se cobra: a página mostra o erro e o pedido pode ser repetido sem cobrar duas vezes.
- Pulseiras NFC: na primeira leitura na Caixa aparece "Pulseira nova: registar". O número do chip não é secreto (há chips que o copiam); para mais segurança usar QR com código aleatório.
- Leitores de QR USB/Bluetooth funcionam como teclado: com o campo "Código" seleccionado, lêem e carregam Enter.
- Lotes de QR, movimentos e definições ficam no RestoGest (`/pulseiras`), num computador.
- APK assinada com a chave de debug: chega para instalar à mão. Para a Play Store, criar uma chave de release.
