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
2. Abrir **Pulseiras** e escrever o servidor (ex.: `https://<domínio>`).
3. **Ligar o terminal à unidade** (uma vez): no painel de gestão, Definições → Pulseiras → Terminais →
   "Gerar chave" na unidade; escrever a chave (`XXXX-XXXX-XXXX`) no terminal. Gerar outra chave desliga
   os terminais dessa unidade.
4. Autorizar a câmara ("Enquanto uso a app").

## Entrar
- O terminal mostra um botão por utilizador com **PIN** e acesso às pulseiras nessa unidade
  (perfil **Bar** só cobra; **Caixa**/Gerente também activa, carrega e reembolsa).
- O PIN (4 números) define-se em Definições → Utilizadores. 5 PINs errados seguidos bloqueiam esse
  utilizador 5 minutos.
- **5 minutos sem actividade** (toque, tecla ou pulseira lida) a sessão sai sozinha e volta à escolha
  do utilizador; conta também com a app fechada ou em segundo plano. "Trocar utilizador" sai logo.

O endereço tem de ser **https** (a câmara no browser só funciona em https ou localhost).
Voltar: mudar o servidor ou sair.

Teste por cabo: `adb reverse tcp:5173 tcp:5173` e servidor `http://localhost:5173` (http só é aceite em localhost).

## Impressora (talões)
Nos terminais com impressora térmica integrada e o serviço **NYX** (`net.nyx.printerservice`, ex.: MIRAY):
- Cobrar → sai o **PEDIDO** (para o bar: nº do dia, artigos em letra grande, nome do cliente) e o
  talão de **CONSUMO** do cliente (artigos, total, saldo). Caixa → talão de **CARREGAMENTO**.
  Botões para reimprimir no fim de cada operação.
- O logotipo do topo é o de Definições → Empresa (convertido a preto e branco).
- A app imprime sem o ecrã "Imprimir" do Android: `NyxPrinter.java` chama o serviço directamente
  (transacção 11 = printBitmap). Cada talão vai numa só imagem de 384 pontos (58 mm), sem avanço
  no fim — partir em fatias ou avançar papel fazia a impressora recolher o fim do talão.
- Ao imprimir com o cabo USB ligado ao computador, o MIRAY perde a ligação USB (o motor da impressora);
  não afecta o uso normal.
- Sem o serviço NYX (outro modelo), os botões abrem a impressão normal do Android.

## Notas
- Sem rede não se cobra: a página mostra o erro e o pedido pode ser repetido sem cobrar duas vezes.
- Pulseiras NFC: na primeira leitura na Caixa aparece "Pulseira nova: registar". O número do chip não é secreto (há chips que o copiam); para mais segurança usar QR com código aleatório.
- Leitores de QR USB/Bluetooth funcionam como teclado: com o campo "Código" seleccionado, lêem e carregam Enter.
- Lotes de QR, movimentos e definições ficam no RestoGest (`/pulseiras`), num computador.
- APK assinada com a chave de debug: chega para instalar à mão. Para a Play Store, criar uma chave de release.
