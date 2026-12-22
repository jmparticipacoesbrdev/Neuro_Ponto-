# Neuro Ponto — app Android e iOS (Capacitor)

O app abre o Neuro Ponto direto do servidor. Mudanças nas telas chegam ao app com o deploy do site;
só é preciso gerar uma nova versão quando algo desta pasta mudar.

Requisitos: Node 24+. Para o Android, Android Studio (com SDK e JDK). Para o iOS, um Mac com Xcode.

## Testar no Android (celular por USB ou emulador)

1. Na raiz do projeto, deixe o Supabase local e o servidor (`npm run dev`, porta 3000) rodando.
2. Ative a depuração USB no celular e conecte-o.
3. Nesta pasta:

```bash
npm install
npm run sync          # aponta o app para http://localhost:3000
npm run android:usb   # o "localhost" do celular passa a ser este computador
npm run android:run   # compila, instala e abre
```

Repita `android:usb` sempre que reconectar o cabo. O teste usa USB, e não o IP da rede Wi-Fi,
porque o GPS do WebView só funciona em HTTPS ou em `localhost`.

## Gerar para produção

O endereço do servidor fica gravado no app durante o `sync` e precisa ser HTTPS:

```powershell
$env:CAP_SERVER_URL = 'https://ponto.suaempresa.com.br'; npm run sync
```

Depois, gere o pacote assinado no Android Studio (`npm run android:open`). O arquivo de assinatura
não deve ser commitado. O identificador `br.com.neuroponto.app` não pode mudar após a publicação.

## iOS

No Mac: `npm install`, `npm run sync` (com `CAP_SERVER_URL`) e `npm run ios:open`. No Windows, o `sync`
atualiza só o Android.

## Abertura animada

É o arquivo `resources/splash.html` (só CSS e SVG; abra no navegador para ver). O app a mostra por cima
do site e a retira quando ele termina de carregar, depois de no mínimo 2,6 s. O tempo e a saída ficam em
`OpeningScreen.java` (Android) e `CapacitorView.swift` (iOS). Depois de mudar, rode `npm run sync` e gere
uma nova versão do app.

## Limitações

- Não funciona sem internet: aparece uma tela de aviso com "Tentar de novo".
- Arquivos fiscais gerados pelo RH devem ser baixados pelo computador.
