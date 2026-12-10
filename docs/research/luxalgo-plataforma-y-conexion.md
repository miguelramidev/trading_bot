# Vela de LuxAlgo: qué es, qué incluye gratis y cómo se conecta con el bot

- **Fecha:** 2026-12-10
- **Pedido por:** CEO
- **Profundidad:** normal

## Respuesta corta
"Vela Luxo Algo" es **Vela, la plataforma de gráficos web de LuxAlgo** (`vela.luxalgo.com`), no un indicador de TradingView. Corre Pine Script v5/v6, así que se pueden escribir y pegar indicadores propios. El plan gratis es más generoso que el de TradingView Basic. **No tiene API pública para dibujar desde el bot** y los **webhooks son de pago** (desde Essential). Sí hay camino gratis hacia Telegram: alertas propias de Vela con entrega a Telegram. Recomendación: usar Vela como visor, con un link al gráfico en el mensaje de Telegram (cuando se confirme el formato del link) y un Pine Script propio que replique el Donchian 50d y el stop del bot. No conectar nada que opere.

## Hallazgos

**1. Qué es y qué incluye el plan gratis** (confianza **alta** para lo que dice la propia LuxAlgo; es dato de vendedor)
- Vela es la plataforma de gráficos de LuxAlgo, con Quant (agente que escribe scripts), Orderflow, Replay, Scripting (Pine Script), Backtesting, Paper Trading, Journal y Alertas [1]. Su núcleo open source (Apache 2.0) salió el 2026-09-03 [4]. Ojo: hay dos cosas con el mismo nombre: la plataforma alojada (`vela.luxalgo.com`) y la librería open source `vela.dev`. Al CEO le sirve la primera.
- Datos: Binance spot y perpetuos entre las fuentes crypto, incluso en Free. Los perpetuos llevan sufijo `.P` y el proveedor se fija con `binance:BTCUSDT.P` (el ejemplo oficial usa Bybit) [5]. No hay una página que diga "USDⓈ-M" textualmente: **inferencia**, probar a mano que el precio coincide con Binance Futures.
- Free: sin límite de tiempo ni tarjeta; 16 gráficos por pestaña; 5.000 velas históricas por gráfico; 10 workspaces guardados; 5 alertas personalizadas; alertas de precio ilimitadas; lista de 10 símbolos [1][2]. Las alertas gratis disparan solo al cierre de vela (coincide con la regla de velas cerradas del bot) [3].
- Indicadores por gráfico en Free: la página habla de "herramientas ilimitadas por gráfico" [resultado de búsqueda sobre luxalgo.com/vela], pero la página de Vela no lo especifica. **No confirmado** con fuente directa.
- Las temporalidades del plan gratis no están listadas en las páginas leídas.
- Precios Vela (lista, mensual / anual por mes) [1]: Essential 24,99 / 21,24 USD; Premium 39,99 / 31,99; Ultimate 59,99 / 41,99; Ultra 119,99 / 65,99. Hay descuentos promocionales frecuentes. Garantía de 30 días, sin prueba gratis.
- TradingView (anual por mes) [6]: Basic 0 (2 indicadores por gráfico, 1 gráfico por pestaña, 3 alertas de precio, sin webhooks, 5K velas); Essential 12,95 (5 indicadores, webhooks); Plus 29,95 (10); Premium 59,95 (25); Ultimate 199,95 (50).

**2. Scripts e indicadores** (confianza **media**)
- Se escriben en **Pine Script** (v5 y v6, vía el motor PineTS, licencia AGPL-3.0 del addon) [4][3]. Hay editor Pine, scripts guardados (hasta 200.000 caracteres), importación de `TradingView/ta` y el agente Quant que genera código [7]. Los scripts de TradingView "se pueden portar" según LuxAlgo [4]; no se probó cuánto de Pine soporta (por ejemplo `request.security` para el Donchian diario no está documentado).
- Reproducir los del bot: EMA, ATR, RSI, Bollinger, ADX y Donchian existen como funciones estándar de Pine; con los mismos parámetros debería dar lo mismo **(inferencia, hay que comparar valores contra el bot)**. Ojo con diferencias de suavizado (ATR/ADX de Wilder vs EMA) y con que el bot usa solo velas cerradas.
- Compartir: el diálogo de Workspaces permite compartir un layout (gráficos, dibujos, indicadores) por link; quien lo abre debe iniciar sesión [resultado de búsqueda sobre docs.luxalgo.com/vela/user/workspace]. **No hay import/export de plantillas en archivo** documentado. Las plantillas de indicadores son ilimitadas en todos los planes [2].

**3. Conexión con el bot** (confianza **media**)

| Camino | Gratis | Límites y riesgos |
|---|---|---|
| Plataforma a bot: webhook | No: Essential o más (24,99 USD/mes) [2][8] | Requiere URL pública en 80/443 en el VPS; firma HMAC-SHA256 `X-LuxAlgo-Signature` con secreto `whsec_` (va en `.env`, no en git); LuxAlgo avisa que puede retrasarse, saltarse o duplicarse [8]. Riesgo: el bot recibiría eventos externos; debe ignorarlos como orden (el bot nunca opera) y dedupe por `X-LuxAlgo-Event-Id`. Es valor bajo para este caso. |
| Plataforma a Telegram | Sí: en Free, alertas a Telegram, Discord, Slack, correo [3] | Solo 5 alertas personalizadas en Free. Duplicaría los avisos del bot: útil solo para confirmar (por ejemplo "cierre diario rompe Donchian"). |
| Plataforma a bot: API REST | No encontrada | Solo hay API de la librería open source (JavaScript) para quien embebe los gráficos [4]. |
| Bot a plataforma: dibujar señal, stop y TP | No hay API hosted | Los dibujos se guardan con `drawings.toJSON()` en la librería, pero no hay forma documentada de empujar dibujos a `vela.luxalgo.com` desde fuera. Alternativa: un Pine Script propio con entrada manual de precios (entrada, stop, TP) o un layout compartido. |
| Link al gráfico en el mensaje de Telegram | Sí, costo cero | La doc dice que **no hay persistencia por URL** de símbolo y temporalidad; solo se vio `https://vela.luxalgo.com/chart?chart=maximized` [4][9]. Un link con par y temporalidad **no está confirmado**: probar a mano con la interfaz. Link al layout compartido: pide sesión. Sin secretos ni datos de la cuenta en el link. |
| Plantilla/layout guardado | Sí (10 workspaces en Free) | Se arma una vez a mano y se comparte por link. |

## Recomendación (valor contra esfuerzo)
1. **Hoy, esfuerzo casi nulo:** armar un layout "bot" en Vela Free (par `.P`, 1d y 4h/1h, EMA, Bollinger, ADX, RSI, ATR, Donchian 50) y guardarlo/compartirlo. Verificar que las velas coinciden con Binance Futures.
2. **Esfuerzo bajo:** un Pine Script propio con los parámetros de `src/config/` (`dca.ts`, `trend.ts`) que dibuje Donchian 50d y el stop, comparado contra los valores del bot en 3 a 5 velas antes de confiar. Pedir a Quant que lo escriba y revisar a mano.
3. **Esfuerzo bajo:** link de Vela (o del layout compartido) en el mensaje de Telegram, si la prueba manual muestra que abre el par correcto. Si no, link al gráfico de Binance como respaldo.
4. **Descartar por ahora:** webhooks (pago, y el bot no necesita recibir nada) y dibujar desde el bot (no hay API). Revisar si LuxAlgo lo agrega.

## No se pudo confirmar
- Indicadores por gráfico en Free, temporalidades de Free y que el Pine de Vela soporte `request.security` y `ta.adx`.
- Que el `.P` de Binance sea USDⓈ-M y no otro contrato.
- Parámetros de URL para abrir un par y temporalidad.
- Páginas de precio con promociones y varios intermediarios afiliados: validar en `luxalgo.com/pricing` el día de pagar. Terceros dieron cifras distintas; vale la oficial.
- Los datos son de documentación del vendedor, no de pruebas hechas. No se entró con cuenta ni se probó la plataforma.

## Fuentes (consultadas el 2026-12-10)
1. [LuxAlgo, Pricing](https://www.luxalgo.com/pricing/) — oficial, sin fecha.
2. [Docs Vela, FAQ](https://docs.luxalgo.com/platform/getting-started/faq) — oficial.
3. [LuxAlgo, Alerts](https://www.luxalgo.com/features/alerts/) — oficial.
4. [LuxAlgo, Introducing Vela](https://www.luxalgo.com/blog/introducing-vela/) y [vela.dev/compare](https://vela.dev/compare/) (chequeado sep-nov 2026) — oficial.
5. [Docs Vela, Data](https://docs.luxalgo.com/platform/charts/data) — oficial.
6. [TradingView, Pricing](https://www.tradingview.com/pricing/) — oficial.
7. [Docs Vela, Pine editor](https://docs.luxalgo.com/platform/charts/pine-editor) — oficial.
8. [Docs, Webhooks](https://docs.luxalgo.com/docs/ai-strategy-alerts/webhooks) — oficial.
9. [Docs Vela, Workspace](https://vela.dev/docs/vela/user/workspace) — oficial.
