# Estrategias con evidencia para futuros de cripto con capital chico ($50, un bot a la vez)

- **Fecha:** 2026-12-09
- **Pedido por:** TB-26
- **Profundidad:** profunda (no repite TB-2, TB-3, TB-4, TB-7 ni TB-16: de ahí salen mínimos, comisiones y funding)

## Respuesta corta

- **No hay evidencia sólida, en fuentes confiables, de expectativa positiva después de costos a 1h–4h con baja frecuencia en futuros de cripto.** La evidencia buena (papers revisados por pares o de instituciones reconocidas) es de **seguimiento de tendencia / momentum de series de tiempo a escala diaria o mayor** [1][2][3][4][5][6]. A 1h–4h solo hay estudios sobre Bitcoin con resultados mixtos (momentum y reversión a la vez) y sin costos claros [8][9].
- **Grid:** el único paper encontrado (Chen et al., arXiv 2025, preprint) concluye que sin información de tendencia su valor esperado es cero, y que con comisiones el inversor corre un "alto riesgo de perder dinero" [10]. Ojo: ese resultado vale para cualquier regla en un camino aleatorio simétrico; no prueba que el grid sea peor que otra, solo que no tiene ventaja sin información de tendencia. La pausa se apoya sobre todo en el **backtest TB-16 (PF 0,46, 30% de aciertos)** y en esa ausencia de ventaja teórica, no en que la literatura lo haya demostrado. **Recomendación: pausarlo.**
- **DCA/promediar a la baja:** no hay evidencia de ventaja y el backtest da PF 1,01, indistinguible de cero; cambia la forma de la distribución (muchos aciertos chicos, pérdidas grandes), no el promedio. Hay que **achicarlo** (0 a 2 órdenes DCA) y medir por operación, no por tasa de aciertos.
- **Validación:** con las expectativas que mostró TB-16 (~0,002 USDT/operación, PF 1,01), **ninguna muestra realista distingue esa expectativa de cero**. Para detectar una ventaja de 0,1 R por operación hacen falta ~800 operaciones (cálculo propio, sección 4). Cuatro semanas en papel sirven para probar la ejecución, no para validar estadísticamente.
- Lo único con respaldo fuerte es **tendencia diaria (Donchian/medias móviles) con tamaño por volatilidad**; choca con dos reglas del proyecto (se descartó operar a mano; el horizonte es 1h–4h). Es una decisión del CEO (sección "Ajustes").

## Hallazgos

Escala de confianza: **alta** = fuente primaria o dos independientes; **media** = una sola fuente confiable; **baja** = indicios. Aclaro en cada caso si leí el paper completo o solo el resumen: **casi todos los papers los leí a nivel de resumen/ficha** (el texto completo estaba bloqueado, en PDF ilegible o de pago); los números salen de ahí.

### 1. Qué estrategias tienen evidencia (confianza global: media para tendencia diaria; media-baja para 1h–4h, porque casi todo lo leí por resumen)

**Distinción clave: tipo de mercado y horizonte.**

| Evidencia | Mercado | Horizonte | Fuente |
| --- | --- | --- | --- |
| Time-series momentum, 58 futuros líquidos (acciones, divisas, materias primas, bonos); persistencia a 1–12 meses, retornos anormales con poca exposición a factores conocidos | Tradicional (no cripto) | Mensual | Moskowitz, Ooi, Pedersen, JFE 2012 [1] |
| Seguimiento de tendencia en 67 mercados desde 1880 | Tradicional | Mensual | Hurst, Ooi, Pedersen, JPM 2017 [2] |
| Momentum de series de tiempo diario y semanal significativo en BTC, XRP, ETH | Cripto | Diario/semanal | Liu y Tsyvinski, RFS 2021 [3] |
| Factor de tendencia (CTREND) combina precio y volumen de varios horizontes en más de 3.000 monedas; no lo explican factores conocidos; sobrevive a costos y persiste en monedas grandes y líquidas | Cripto (sección transversal, no una señal operable en un solo par) | Diario/semanal | Fieberg et al., JFQA 2025 [4] |
| Precio/media móvil predice retornos diarios de BTC dentro y fuera de muestra | Cripto | Diario | Detzel et al., Financial Management 2021 [5] |
| ~15.000 reglas técnicas en 4 monedas; tras corregir por data snooping una gran parte sigue siendo significativa (no leí las cifras de costo de equilibrio) | Cripto | Diario | Hudson y Urquhart, Ann. Oper. Res. 2021 [6] |
| Ensamble de canales Donchian (lookbacks de 5 a 360 días, **no confirmado**: la lista salió de un resumen de buscador, no del paper) en las 20 monedas más líquidas, tamaño por volatilidad: Sharpe > 1,5 neto de comisiones, alfa 10,8% anual contra BTC. **Working paper (Swiss Finance Institute 25-80); los supuestos de costo, período y drawdown no figuran en el resumen que leí** | Cripto | Diario | Zarattini, Pagani, Barbon, 2025 [7] |
| Primeros 30 minutos predicen los últimos 30 (liquidez); efecto mayor con volumen/volatilidad altos | Cripto (BTC) | Intradía | Shen, Urquhart, Wang, Financial Review 2022 (vía ficha) [8] |
| Momentum **y** reversión intradía en BTC, cambian con saltos de precio, FOMC, liquidez y COVID; una estrategia de timing rinde más que comprar y mantener; **no dice si es después de costos** | Cripto (BTC, 2013-2020) | Intradía | Wen, Bouri, Xu, Zhao, NAJEF 2022 [9] |

**Calidad y límites (importan):**
- La evidencia de cripto es **corta** (desde ~2015, con pocos ciclos, dominada por subas fuertes). Un paper sobre grids señala que sus ganancias vienen sobre todo de la suba 2021-2024 [10]; el mismo cuidado vale para las tendencias. (Inferencia mía.)
- **Cuidado con el Sharpe > 1,5 de Zarattini et al.:** es de una **cartera de 20 monedas** en una muestra desde ~2015 que fue mayormente alcista (juicio mío, sin fuente), con supuestos de costo que no pude leer [7]; no es lo que se obtendría con un solo par y una posición a la vez. Como contexto del momentum transversal: Liu, Tsyvinski y Wu, Journal of Finance 2022 (tres factores: mercado, tamaño y momentum, de sección transversal, no series de tiempo) [28].
- **El momentum cripto cambió:** una revisión de Borri, Liu, Tsyvinski y Wu (2025) informa que el momentum transversal de 2 semanas sigue significativo (t = 3,70 desde 2020), pero los de 12 y 24 semanas **no** son significativos desde 2020 [11]. Esa revisión no trata tendencia de series de tiempo.
- **Nada de esto es a 1h–4h con costos.** No encontré ningún estudio revisado por pares que pruebe mean reversion o momentum de 1h–4h en futuros de cripto **neto de costos** (búsqueda dirigida; ausencia de evidencia, no prueba). Para pares: Fil y Kristoufek (IEEE Access 2020) reportan reversión a 5 minutos y rentabilidad mucho mejor a alta frecuencia que a diario (−0,07% mensual diario vs 11,61% mensual a 5 min), pero el resumen no aclara costos [12]; otra publicación revisada (Grande et al., Mathematics 2024) advierte que las comisiones por mantener posiciones eliminan el exceso de retorno [13].

**Tabla comparativa**

| Estrategia | Evidencia y calidad | Expectativa / Sharpe reportado | Operaciones típicas | Sensibilidad a costos y funding | ¿Bots de Binance? | ¿Encaja con $50 y 1 bot? |
| --- | --- | --- | --- | --- | --- | --- |
| Tendencia / TSMOM diaria | Alta en mercados tradicionales [1][2]; media en cripto (varios journals, escala diaria) [3][4][5][6] | Sharpe > 1,5 neto en cartera de 20 monedas (WP) [7]; por moneda, bastante menor (sin cifra verificada) | Pocas por año y par | Baja (se opera poco) | No (órdenes a mano con stop; ver "Ajustes" sobre usar Futures DCA como "orden con TP/SL") | Sí en lo mínimo, pero 1 solo par = poca diversificación y validación lenta (Sección 4) |
| Breakout (Donchian) | Es una forma de tendencia; entra en [7] | idem | idem | idem | idem | idem |
| Momentum/reversión intradía BTC | Media-baja: revistas revisadas, resultados mixtos y sin costos claros [8][9] | No se reporta neto | Muchas | Alta | No | No recomendable por ahora |
| Mean reversion 1h–4h | **Sin evidencia neta de costos encontrada**; hay indicios a 5 min en pares [12] | — | Muchas | Alta [13] | Grid (aproximación) | No |
| Carry de funding (spot largo + perp corto) | Alta en la existencia: carry promedio > 10% anual, hasta 60% en picos; carry alto predice caídas (BIS WP 1087, abril 2023; una revisión de octubre 2025 **no confirmada**: la página muestra solo abril 2023) [14]. La revisión [11] reporta Sharpe 6,45 en toda la muestra, **4,06 desde 2024 y negativo en 2025** | "~8%" de retorno medio por funding según [11] (**no confirmado**: no verifiqué si es anual ni el período), con tendencia decreciente [11] | Muy pocas | Baja | No (requiere spot y futuro a la vez, dos billeteras) | No: con $25 por pata son ~$2/año, y se comprime |
| Futures Grid neutral | Baja: valor esperado ≈ 0 sin información de tendencia (vale para cualquier regla en un camino aleatorio simétrico) y "alto riesgo de perder dinero" con comisiones [10] | Backtest TB-16: PF 0,46 | Muchas | Alta | Sí | No, por ahora |
| Futures DCA en tendencia | Baja: sin estudio sobre el bot; ver sección 3 | Backtest TB-16: PF 1,01 | Pocas-medias | Media (stop cercano, costos ×2 negativo) | Sí | Marginal |
| Convencional (entrada + stop + TP, long/short, a mano; tendencia/breakout) | Media-alta a escala diaria y en cartera (varios journals) [1]–[7]; 1h–4h con una posición: inferencia propia sin respaldo directo; un solo par = Sharpe individual pequeño [26]; costos pesan más en lo rápido [25] | Sin % de aciertos ni R:R verificados; forma: asimetría positiva [25]; pocos aciertos y R:R alto es inferencia propia | Pocas (estimación mía: 1–4/mes/par a 4h) | Media: 3–7% del riesgo a 4h, 6–13% a 1h; funding ~1–2% del riesgo (cuenta propia) | No (3 órdenes a mano) | Sí en pares con mínimo $5 (nocional $16–65); BTC no llega a $50 con riesgo 2% |

### 2. Por qué el grid neutral pierde con capital chico (confianza: media)

- **Lo que dice la literatura.** Chen, Chen y Jang (arXiv 2025) modelan el grid como camino aleatorio y concluyen que **sin información sobre tendencia el valor esperado del grid es cero**, **sin contar comisiones** (Claim 2); con comisiones, el inversor "enfrenta un alto riesgo de perder dinero". Aclaración: ese cero vale para **cualquier regla** en un camino aleatorio simétrico; no prueba que el grid sea peor que otra regla, solo que no trae ventaja sin información de tendencia. Su variante dinámica (DGT, reinicia el grid) da IRR positivo en algunos parámetros (hasta ~60–70% en el mejor caso) con drawdown de ~50% en ETH cuando el mercado cayó ~80%; pero es **un solo paper en arXiv**, sobre **spot** BTC/ETH 2021-2024 (suba fuerte) y con una comisión de otro exchange (OKX 0,08%) sobre datos de Binance [10]. (Se retiró de esta sección el modelo estocástico de Taranto et al.: no pude abrir el texto y no lo uso como apoyo.)
- **Lo que dice la mecánica de Binance** (ya en TB-3): en la grilla **aritmética** la ganancia por grilla (versión "higher") es `(1−c)·d/piso − 2c`; en la **geométrica**, `(1−c)·r − 1 − c` (r = razón entre niveles; fórmula aportada por el verificador, no la releí en la FAQ); si es menor que la comisión maker, el grid puede no cubrir costos [16].
- **Inferencia mía, con números del proyecto** (no es de una fuente): el grid vende "volatilidad": junta ganancias chicas y constantes (cada ciclo gana el paso, p. ej. 1,5% del nocional de la orden) y pierde de golpe cuando el precio rompe el rango (el stop). Con $50 y peor caso ≤ 5% ($2,50), el nocional por orden es de ~$5–12, así que cada ciclo deja centavos (≈ $0,10–0,18 con paso de 1,5%) y un solo stop cuesta del orden de $1–2: hacen falta ~10 ciclos limpios por cada ruptura. Con 30% de aciertos en validación, eso no se cumple. La comisión maker (0,04% ida y vuelta) no es el problema principal; lo es la **ruptura**, y el detector (ADX < 20 y Bollinger angosto) no prueba que el rango siga.
- **Variantes con evidencia:** solo la de Chen et al. (débil, ver arriba). **Conviene pausarlo por ahora** (sin borrar el código), sobre todo por el backtest TB-16 (PF 0,46) y la ausencia de ventaja teórica sin información de tendencia; la literatura no lo "prueba" perdedor. Reabrir solo si aparece evidencia neta de costos en futuros. Confianza **media**.

### 3. DCA / promediar a la baja (confianza: baja a media)

- **Lo que no aplica:** Constantinides (JFQA 1979) trata del DCA de **calendario** (invertir cuotas iguales), no del bot de Binance; concluye que es dominado por estrategias que usan información nueva [17]. No dice nada del bot.
- **Teoría:** en un juego justo, ninguna regla de agregar posiciones o detenerse cambia el valor esperado (teorema de parada opcional; las "estrategias de doblar" violan las condiciones solo si la riqueza es ilimitada; con riqueza finita la ruina compensa) [18]. **Inferencia mía** para el bot: cada orden DCA tiene la misma expectativa que la base; promediar sube el tamaño medio, la tasa de aciertos y la cola izquierda, no el promedio. Coincide con TB-16: 56,9% de aciertos y PF 1,01.
- **Evidencia empírica sobre "promediar a la baja":** mixta y de acciones, no de cripto. Encontré un estudio (fondos de cobertura, "Doubling Down") que reporta alfa al agregar a perdedores y otro (fondos de Taiwán) que reporta pérdida de 80–120 pb. **No pude identificar autores ni revista en ninguno**: no los uso como base [ver "No se pudo confirmar"].
- **Cómo mejorar sin sobreajustar** (con lo que sí tiene respaldo):
  1. **Filtro de tendencia de escala diaria**: las señales con respaldo en cripto son diarias [3][5][6][7]; el EMA200 de 4h equivale a ~33 días y ya cumple parte de eso. Agregar un filtro diario (media móvil o canal Donchian de 20–100 días) es de bajo riesgo de sobreajuste (un parámetro, valores estándar). Confianza media.
  2. **Tamaño por volatilidad (ATR)**: el ensamble de [7] usa tamaño por volatilidad. El proyecto ya usa ATR para el espaciado de las órdenes DCA; el stop sigue siendo estructural (EMA50 4h o mínimo de 10 velas). Comparar un stop en múltiplos de ATR de 4h contra el actual es una prueba chica y razonable, pero **no hay fuente que diga qué múltiplo**.
  3. **Menos órdenes DCA (0–2)**: las 205 de 805 señales rechazadas por stop cercano vienen de que la última orden DCA debe llenarse antes del stop. Con menos órdenes ese rechazo casi desaparece. Es consecuencia lógica, no hay estudio.
  4. **TP dinámico:** **no encontré evidencia** (ni a favor ni en contra). Fijar el TP por múltiplo de ATR en vez de % es una hipótesis a probar, no un hecho.
  5. **Regla de costo:** Carver (*Systematic Trading*, 2015) propone limitar los costos a ~1/3 del Sharpe bruto esperado; **la cifra la vi solo en resúmenes de blogs (no vale como fuente) y no abrí el libro**: verificar antes de citarla.
- **Pares y condiciones:** no hay estudio que diga qué pares favorecen al DCA. Lo respaldado: el efecto de tendencia persiste en monedas **grandes y líquidas** [4]; el carry alto predice caídas [14], así que un **funding muy alto a favor del lado largo** es motivo de cautela (filtro de precaución, no de estrategia). Los pares de TB-4 (SOL, XRP, BNB, NEAR, AAVE) cumplen liquidez.
- **Aritmética de costo (propia, con los supuestos del backtest: taker 0,05% por lado y 0,05% de deslizamiento en entrada a mercado y stop):** costo ≈ 0,2% del nocional por operación. Contra el stop como "riesgo": stop 1% → los costos son 20% del riesgo; 2% → 10%; 3% → 6,7%; 5% → 4%. Con TP 1,5% y stop 3,5% hace falta ~74% de aciertos para empatar (gana ~1,3 neto, pierde ~3,7). Un TP de 1–3% con stop de 3–5% **exige una tasa de aciertos muy alta**; el TB-16 (56,9%) quedó lejos.

### 4. Validar con honestidad, con el tramo de validación ya usado (confianza: alta en lo metodológico)

**Qué dice la literatura:**
- Harvey, Liu y Zhu (RFS 2016): por la cantidad de pruebas hechas, un hallazgo nuevo necesita **t > 3,0**, no 2,0 [19].
- Bailey y López de Prado (2014): el **Deflated Sharpe Ratio** corrige por selección entre muchas variantes y por no normalidad; el **Minimum Track Record Length** es mayor cuanto más asimétricos y de colas gordas sean los retornos [20]. Bailey, Borwein, López de Prado y Zhu (J. Comput. Finance 2017): el *hold-out* simple es poco fiable en backtests y proponen estimar la **probabilidad de sobreajuste** (CSCV) [21].
- Lo (FAJ 2002): el Sharpe estimado es impreciso con muestras chicas. Fórmulas estándar (Lo 2002, bajo retornos iid): t = √n · SR y Var(SR) ≈ (1 + SR²/2)/n [22]. La autocorrelación puede inflar o desinflar el Sharpe anualizado (en su ejemplo de fondos de cobertura, sobreestimado hasta ~65%; no es una constante). Benhamou [23] se cita solo para la distribución t no centrada de √n·SR (iid normal).

**Mi aplicación:** el tramo de validación **ya se vio** y se ajustó con él (TP 3% elegido en optimización y también reportado en validación): cualquier ajuste nuevo evaluado en el mismo tramo es otra prueba sobre los mismos datos. Propuesta:
1. **Congelar una hipótesis por escrito antes de mirar datos nuevos** (parámetro, valor, métrica, umbral). Es una práctica estándar de la literatura de multiple testing [19][20]; la redacción concreta es recomendación mía.
2. **Datos nuevos = el tiempo que pase desde hoy** (o un par/símbolo nunca usado), sin tocar nada hasta juntar la muestra mínima. Walk-forward = repetir ese procedimiento por ventanas.
3. **Contar cuántas variantes se probaron** (para el DSR y el umbral t > 3).
4. **Tamaño de muestra** (cálculo propio con t = √n·SR por operación; σ = desvío por operación; μ = expectativa; potencia 80%, bilateral 5%: n ≈ 7,85·(σ/μ)²):

| Expectativa verdadera (con σ = 1 R) | n para distinguirla de cero (t≥2) | n si se exige t≥3 |
| --- | --- | --- |
| 0,30 R | ~87 | ~164 |
| 0,20 R | ~196 | ~369 |
| 0,10 R | ~785 | ~1.480 |
| 0,05 R | ~3.140 | ~5.900 |

   Aplicado a TB-16 (inferencia desde 56,9% de aciertos y PF 1,01): ganancia media ≈ 0,77 de la pérdida media, expectativa ≈ 0,004 pérdidas medias y σ ≈ 0,87 → σ/μ ≈ 200 → **más de 300.000 operaciones** para distinguirlo de cero. O sea: no es una ventaja medible ni económicamente relevante. Y las 65 operaciones de validación vienen de 5 pares con correlación diaria de 0,5 a 0,85 (TB-4), así que no son independientes (la muestra efectiva es menor; inferencia mía).
5. **Papel (TB-17):** a ~9 operaciones por mes en validación (65 en ~7 meses), 4 semanas dan ~5–9 operaciones y con un solo bot abierto, menos. **No sirve para validar expectativa**; sirve para verificar ejecución, redondeos, mínimos y tiempos del CEO. La regla de "no peor que la mitad del backtest" no tiene potencia estadística con ese n; decirlo explícitamente en el ticket.
6. Una estrategia que opera poco (tendencia diaria, decenas de operaciones por año) tarda **años** en validarse con sus propios datos nuevos: el respaldo viene de la literatura y de pruebas en muchos pares/períodos, no de la muestra propia (inferencia mía).

### 5. Restricciones prácticas con $50 (confianza: alta en lo oficial, media en los cálculos)

Datos de TB-2/TB-4 (API pública de Binance, 2026-12-08): `minNotional` 5 USDT en 516 de 522 perpetuos USDT; BTC 50; ETH, LINK, BCH, LTC y ETC 20. Comisión base maker 0,02% / taker 0,05%; −10% pagando con BNB. Funding de 8 h en SOL, XRP, BNB, NEAR, AAVE (ENA y HYPE de 4 h).

- **Peso de costos sobre el riesgo** (con riesgo 2% = $1 y peor caso 5% = $2,50): ver tabla de la sección 3; una operación con stop del 1% gasta ~20% del riesgo solo en costos de ida y vuelta con deslizamiento, y es el caso donde el `cost_to_profit` rechaza.
- **Tamaño:** con $50, 5x y riesgo $1, el nocional es `1 / (distancia al stop + ~0,15%)`. Stop 3% → ~$32 de nocional (1x); stop 1% → ~$87 (2x). Cabe el mínimo de $5 por orden en cualquier par de la lista (SOL ~0,09; XRP ~6,4; DOGE ~104 unidades, de TB-2).
- **Pares con mínimo más bajo sin perder liquidez:** los 516 con $5 incluyen SOL (1.454 M de volumen 24h), XRP (492 M), NEAR (329 M), BNB (249 M), DOGE (193 M), SUI (98 M), AAVE (85 M) [24]. Los pares raros con volumen alto y funding de 4 h con tasas extremas (ZETA −0,62%) se evitan (TB-2).
- **BTC ($50 de mínimo):** el mínimo es por **nocional**, no por margen: con $50 de capital y 3x, una orden manual de $50–150 cabe. Lo que no está probado es si los bots Futures Grid/DCA aplican el mínimo por cada orden interna (TB-2/TB-7: **sin confirmar**). Para una estrategia de tendencia con órdenes a mano, BTC y ETH serían utilizables.
- **Descuento BNB:** exige saldo de BNB en la cuenta de Futuros; si no, se cobra en USDT sin descuento (TB-2).

## Trading de futuros convencional, sin bots

Pedido nuevo del CEO (2026-12-09): operaciones direccionales con órdenes normales (entrada, stop loss, take profit; long o short), sin Futures Grid ni Futures DCA. El bot da la señal y el CEO pone las órdenes a mano. Supuestos: $50, una posición a la vez, riesgo 2% ($1), peor caso 5% ($2,50), apalancamiento máximo 5x, taker 0,05% / maker 0,02%, deslizamiento 0,05%, funding real. Esto **contradice hoy** la línea "Se descartó operar futuros a mano" de `docs/strategy.md`: es decisión del CEO.

### A. Qué enfoques tienen evidencia seria (confianza: media)

- **Seguimiento de tendencia / breakout tipo Donchian / momentum de series de tiempo:** es la familia con más respaldo (fuentes [1]–[7] de arriba). Todo lo revisado es de **escala diaria o más lenta**; ninguno prueba 1h–4h neto de costos.
- **Matiz importante para un solo instrumento:** Man AHL ("In Crypto We Trend", Rzym y Abou Zeid, dic. 2024; investigación de una gestora institucional, no revisada por pares) encuentra que los mercados individuales de cripto tienen Sharpe **positivo pero pequeño** con cruces de medias y breakouts, que la cartera óptima es de unas 10–15 monedas (cruces) o ~10 (breakouts), que la correlación media entre monedas es ~0,6, y que el Sharpe alto de su cartera concentrada los autores lo atribuyen tentativamente a la historia corta; además dicen que los modelos de otros mercados "no se pueden transferir directamente" a cripto [26]. Es investigación institucional de un gestor, no revisada por pares, con resultados hipotéticos y sin cifras en el texto: evidencia de contexto, no base de cifras. Lo que respalda a Zarattini et al. (Sharpe > 1,5) es una **cartera de 20 monedas**, no una posición a la vez [7]. **Con un solo bot abierto, la evidencia de cartera no se traslada tal cual** (inferencia mía).
- **Velocidad y costos:** Man AHL ("The Need for Speed in Trend-Following", enero 2023; backtest 1995–ago. 2022, con costos de una cartera de USD 5.000 M) confirma retornos ajustados por riesgo después de costos materialmente menores en las velocidades rápidas; la asimetría se mantiene [25]. La tabla con cifras no cargó. Trasladarlo a 1h/4h/diario y concluir que 1h pesa más en costos que 4h y 4h más que diario es inferencia propia. Fuente institucional, no revisada por pares, resultados hipotéticos y de otros mercados.
- **Reversión a la media a 1h–4h:** sin evidencia neta de costos encontrada (ver sección 1). Su estructura (ganancias chicas, stops lejanos) es la misma que ya falló en el Grid. **No recomendada.**
- **Entradas con filtro de régimen (ADX, EMA200):** **no encontré fuente** que pruebe que un filtro ADX mejore la tendencia en cripto. El respaldo es indirecto: precio contra media móvil predice retornos diarios de BTC [5] y Lo, Mamaysky y Wang (J. Finance 2000) hallaron, en acciones de EE. UU. 1962-1996, que el análisis técnico "aporta información incremental y puede tener algún valor práctico" [27] (leído solo por resumen, confianza media). El filtro actual del proyecto (ADX, EMA) es razonable pero **sin respaldo propio**; hay que tratarlo como una hipótesis.
- **Entradas intradía en BTC:** momentum y reversión conviven y cambian con saltos de precio, liquidez y eventos [8][9]; no son una regla estable para operar con stop y TP fijos.

### B. R:R, % de aciertos y operaciones por mes (confianza: baja)

- **Lo que sí está respaldado:** la forma del resultado. El seguimiento de tendencia tiene asimetría positiva [25]. Que eso implique **% de aciertos bajo y R:R alto** es inferencia propia.
- **Cifras de % de aciertos y R:R:** **no encontré ninguna en una fuente aceptable.** Lo que apareció (aprox. 28–40% de aciertos con ganancia media de 2–3 R en un backtest de breakout de 50 sesiones) está en páginas de blogs y de plataformas de trading, que no valen como fuente. Queda **sin confirmar**.
- **Cuenta propia (no es de una fuente):** con costo `c` en R por operación (ida y vuelta), la tasa de aciertos de equilibrio es `(1+c)/(1+R:R)`. Con `c` = 0,07 R (centro del rango 0,03–0,13 R; el equilibrio varía por par y horizonte): R:R 1 → 53,5%; R:R 2 → 35,7%; R:R 3 → 26,8%. Que el piso `minRewardRisk = 2` de `docs/risk-and-goals.md` "calza" con este enfoque es consecuencia aritmética (inferencia propia), a diferencia de Grid y DCA, que operan con R:R < 1 y necesitan aciertos altos.
- **Operaciones por mes:** **sin fuente.** Estimación mía a validar con `pnpm backtest`: del orden de 1–4 por mes por par a 4h y 3–10 a 1h; con un solo bot abierto y 5 pares, quizás 4–8 por mes a 4h. Con tan pocas operaciones, la sección 4 aplica con más fuerza: ~785 operaciones para distinguir 0,1 R de cero son años de datos propios.

### C. Peso de comisiones y funding (cuenta propia; ATR(14) 4h medianos de TB-4)

Supuestos: stop = 2 × ATR, riesgo $1, costo de ida y vuelta 0,20% del nocional (taker 0,05% por lado, más 0,05% de deslizamiento en entrada y en stop; igual que el backtest). Nocional = `1 / (stop% + 0,2%)`. ATR de 1h ≈ la mitad del de 4h (supuesto mío, raíz de 4; **no medido**: hay que calcularlo de las velas).

| Par | ATR 4h | Stop 4h (2 ATR) | Nocional 4h | Costo 4h (% del riesgo) | Stop 1h (~1 ATR 4h) | Nocional 1h | Costo 1h (% del riesgo) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| SOL | 2,19% | 4,38% | $21,8 | 4,4% | ~2,19% | $41,8 | 8,4% |
| XRP | 1,98% | 3,96% | $24,0 | 4,8% | ~1,98% | $45,9 | 9,2% |
| BNB | 1,34% | 2,68% | $34,7 | 6,9% | ~1,34% | $64,9 | 13,0% |
| NEAR | 3,00% | 6,00% | $16,1 | 3,2% | ~3,00% | $31,3 | 6,3% |
| AAVE | 2,73% | 5,46% | $17,7 | 3,5% | ~2,73% | $34,1 | 6,8% |

- **Comisiones:** el costo es de ~0,03–0,07 R por operación a 4h y ~0,06–0,13 R a 1h. Si salen 6 operaciones por mes a 1h, son ~0,6 R por mes (≈ 1,2% del capital por mes, ~14% al año) solo en costos; a 4h con 4 por mes, ~0,2 R (≈ 5% al año). Una ventaja bruta de 0,1 R a 1h depende del par (cuenta propia): en BNB y XRP queda en cero o casi cero; en SOL, NEAR y AAVE queda un residuo de ~0,02–0,04 R. Poner el TP como orden límite (maker) ahorra solo 0,03% del nocional por operación: poco.
- **Funding:** con 0,005%–0,01% por 8 h (TB-2; SOL, XRP, BNB, NEAR, AAVE en ciclo de 8 h), mantener una posición 1 día cuesta o paga ~0,015–0,03% del nocional, es decir **~1–2% del riesgo** con esos stops (BNB a 1h da ~1,9%). Solo pesa con pares de 4 h y tasas extremas (0,05% por 4 h = 0,3% por día ≈ 12,6% del riesgo por día a 1h en SOL). Se paga solo si la posición está abierta en el momento del cobro (00, 08, 16 UTC). Un short cobra si la tasa es positiva (TB-2).
- **Stops más ajustados** (1 ATR de 1h ≈ 1% o menos) hacen subir el costo: con stop 1% el costo es el 17% del riesgo y se acerca al límite de `cost_to_profit` (20%).

### D. ¿Es ejecutable con $50 y los mínimos? (confianza: alta en lo oficial, media en cálculos)

- **Sí en los pares del proyecto.** Los nocionales por riesgo de la tabla ($16 a $65) superan el `minNotional` de $5 (TB-2/TB-4) y el apalancamiento necesario es 1x (BNB a 1h ~1,3x → 2x). Incluso con un stop de ~0,5 ATR 4h en BNB (nocional ~$115) alcanza con ≤ 3x; con 1 ATR 4h (1,34%) el nocional es $64,9 (1,3x). El máximo de 5x no se toca.
- **Peor caso 5% ($2,50):** una pérdida de 2,5 veces la prevista (hueco o deslizamiento en el stop) cabe. El estimado de liquidación está lejos (apalancamiento ≤ 2x; la regla pide ≥ 2 veces el stop).
- **BTC ($50 de mínimo, TB-2):** con riesgo $1 el nocional sale $38 a 4h (stop 2 ATR ≈ 2,4%) y ~$16 a escala diaria (estimación; ATR diario no medido): **no llega al mínimo** con riesgo 2% (haría falta un stop ≤ ~1,8%). ETH (mínimo $20) sí a 4h con stops típicos (ATR no medido en TB-4: sin confirmar). Los pares con $5 de mínimo no tienen problema.
- **Con horizonte diario** (stop 2 ATR diario ≈ 9% en SOL; el rango diario mediano de TB-4 es 4,5%, ATR diario no medido): nocional ~$11 (sigue por encima de $5), el costo cae a ~2% del riesgo, y el funding de mantener una posición varios días pasa de 1% a 2–3% del riesgo por 10 días (30 cobros × 0,005–0,01%), mayor en pares de 4 h. Las operaciones bajan a pocas por año y por par: la evidencia es la mejor, pero la validación con datos propios tarda más.
- **Ejecución humana:** el stop y el TP tienen que estar puestos como órdenes en Binance al entrar (el bot no opera). En 1h el retraso entre señal y orden pesa más; en 4h y diario, mucho menos. El bot debe emitir la señal con precio de entrada, stop y TP ya redondeados a `tickSize` y `stepSize` (regla 6).

### E. Comparación con Grid y DCA

| Aspecto | Grid neutral | DCA | Convencional (stop + TP) |
| --- | --- | --- | --- |
| Evidencia | Baja: alto riesgo de perder con comisiones [10]; pausa por el backtest TB-16 (PF 0,46) | Baja, sin ventaja demostrada | Media-alta a escala diaria y en cartera; a 1h–4h con una sola posición, inferencia propia sin respaldo directo [1]–[7][25] |
| Forma del resultado | Muchas ganancias chicas, pérdida grande por ruptura | Muchos aciertos, cola izquierda | Pocos aciertos, ganancias grandes (R:R ≥ 2) |
| Costos por operación (% del riesgo) | Altos por ciclo | ~6–20% con stops de 1–3% | ~3–13% según horizonte (tabla C) |
| Peor caso | Calculado orden por orden | Todas las órdenes llenas | = stop (más hueco) |
| Operaciones | Muchas | Pocas-medias | Pocas |
| Pasos manuales | Cargar bot en la app | Cargar bot en la app | Entrada, stop y TP (3 órdenes) |
| Encaje con las reglas del proyecto | R:R no aplica | R:R no aplica | Aplica `reward_risk` ≥ 2 y `cost_to_profit` |

**Lectura:** el enfoque convencional es el único de los tres con evidencia académica de la familia (tendencia, a escala diaria y en cartera); que valga a 1h–4h con una sola posición es inferencia propia, sin respaldo directo. Además es el que mejor encaja con las reglas de riesgo ya escritas. Sus puntos débiles: **una sola posición = poca diversificación y validación lenta** (secciones 4 y B), el horizonte 1h–4h no está respaldado, y exige trabajo manual del CEO.

### F. Lo que no se pudo confirmar de esta sección

- % de aciertos y R:R típicos del seguimiento de tendencia en fuentes aceptables; operaciones por mes (todo estimado propio).
- ATR(14) de 1h y diario de los pares (se usó la regla de la raíz de 4 como supuesto; ETH sin ATR en TB-4).
- Cifras de Sharpe por moneda de Man AHL [26] (solo aparecen en gráficos) y si sus datos son de spot o de futuros.
- Si un filtro de régimen tipo ADX mejora la tendencia en cripto: sin fuente.

## Ajustes propuestos para la reunión (de mayor a menor evidencia)

| # | Ajuste | Tipo | Evidencia | Nota |
| --- | --- | --- | --- | --- |
| 1 | **Protocolo de validación:** hipótesis escrita antes de mirar datos nuevos, contador de variantes probadas, umbral t > 3 / DSR, y usar el papel solo para probar ejecución | Proceso (no código) | Alta [19][20][21][22] | Es lo que más protege de seguir ajustando sobre el mismo tramo |
| 2 | **Pausar el Grid neutral** (mantener el código, sin señales) | Decisión de estrategia | Media (backtest TB-16 + ausencia de ventaja teórica sin tendencia [10] + mecánica [16]); la literatura no lo prueba perdedor | Reabrir solo con evidencia neta de costos |
| 3 | **Filtro de tendencia diario** para el DCA (media móvil o Donchian de 20–100 días en la misma dirección) | Parámetro nuevo | Media (señales diarias [3][5][6][7]) | Un solo parámetro; probar valores estándar, no optimizar |
| 4 | **Menos órdenes DCA (0 a 2)** y comparar ganancia por operación en R, no la tasa de aciertos | Parámetro | Media-baja (teoría de parada opcional [18] + datos del propio backtest) | Reduce los 205 rechazos por stop cercano |
| 5 | **Costo mínimo por operación:** distancia del stop ≥ ~3% (costos ≤ ~7% del riesgo) y TP en maker cuando sea posible | Parámetro | Media (aritmética propia + la regla del 20% ya existente) | La regla de Carver de 1/3 del Sharpe: sin confirmar [ver arriba] |
| 6 | **Stop en múltiplos de ATR(4h)** comparado con el stop estructural actual | Parámetro | Baja (sin fuente sobre qué múltiplo) | Probar 2–3 valores como mucho; contarlos como variantes |
| 7 | **Funding muy alto a favor del lado largo como precaución** (no bloquear, avisar) | Parámetro | Baja-media (carry alto predice caídas [14]) | Se podría usar ya como razón "⚠️" en la señal |
| 8 | **Estrategia nueva: tendencia diaria (Donchian/medias) en pocos pares líquidos, tamaño por ATR, stop obligatorio** | **Estrategia nueva** | Media-alta como familia (varios journals [1]–[7]); solo media en cripto y por par | Contradice "se descartó operar a mano" (`docs/strategy.md`) y el horizonte 1h–4h; pocas operaciones: validación lenta. **Hipótesis a verificar en la app:** que un Futures DCA con 0 órdenes DCA, TP y SL sirva como "orden con salida automática" |
| 9 | Momentum/reversión intradía en BTC | Estrategia nueva | Baja (mixta, sin costos) [8][9] | No recomendado |
| 10 | Carry de funding (spot + perp) | Estrategia nueva | Alta en existencia, pero comprimida y negativa en 2025 [11][14] | No ejecutable con los bots y no rinde con $50 |
| 11 | **Trading convencional (entrada + stop + TP a mano) con señal del bot:** tendencia/breakout a 4h o diario, stop por ATR, R:R ≥ 2, un par a la vez (ver sección "Trading de futuros convencional, sin bots") | **Estrategia nueva** | Media-alta como familia a escala diaria [1]–[7]; baja a 1h–4h; no se encontró una fuente aceptable para cifras de aciertos | Variante de la fila 8 sin bots. Contradice "se descartó operar a mano"; preferir 4h o diario a 1h por costos; validación lenta por pocas operaciones |

## No se pudo confirmar

- **Leí casi todos los papers solo a nivel de resumen/ficha.** No abrí los cuadros de Sharpe, costos, drawdown ni período de [7] (Zarattini et al.; SSRN devolvió 403); de [6] no leí los costos de equilibrio; de [8] y [9] no pude ver si son netos de costos; de [15] no abrí el texto.
- Las cifras de Sharpe de Hurst et al. (1,17 / 1,34 / 1,60) las vi solo en un blog (Alpha Architect); **no valen como fuente** y quedan sin confirmar contra el paper [2].
- De Zarattini et al. [7], tampoco confirmé los lookbacks (5–360 días) ni la afiliación de los autores; del BIS [14], la revisión de octubre 2025; de [11], el "~8%" de retorno por funding (si es anual y su período).
- Kosc et al. (2019) (reversión de corto plazo domina al momentum en cripto): lo vi solo citado en un resumen de [Caporale y Plastun, 2020]; no lo verifiqué.
- Estudios de "promediar a la baja" (fondos de cobertura, fondos de Taiwán): sin autores ni revista identificados.
- Libros de referencia (Chan, Kaufman, Aronson, Carver, López de Prado) **no se pudieron consultar en esta sesión** (de pago); no se cita ninguna cifra de ellos como confirmada.
- Si los Futures Grid/DCA aplican `minNotional` por orden interna y si un Futures DCA con 0 órdenes DCA es posible (TB-2, TB-7: sin confirmar).
- Si existe estudio revisado por pares de mean reversion o momentum a 1h–4h neto de costos en futuros de cripto: **no encontré ninguno** en las búsquedas hechas (no equivale a que no exista).

## Fuentes

1. Moskowitz, T., Ooi, Y. H., Pedersen, L. H. — *Time series momentum*. Journal of Financial Economics 104(2), 2012. Paper revisado por pares. https://econpapers.repec.org/RePEc:eee:jfinec:v:104:y:2012:i:2:p:228-250 — consultada 2026-12-09 (ficha, no texto completo).
2. Hurst, B., Ooi, Y. H., Pedersen, L. H. — *A Century of Evidence on Trend-Following Investing*. Journal of Portfolio Management, otoño 2017 (AQR). Paper de revista. https://www.aqr.com/Insights/Research/Journal-Article/A-Century-of-Evidence-on-Trend-Following-Investing — consultada 2026-12-09 (vía ficha de búsqueda).
3. Liu, Y., Tsyvinski, A. — *Risks and Returns of Cryptocurrency*. Review of Financial Studies 34(6), 2021 (NBER WP 24877, 2018). Paper revisado por pares. https://www.nber.org/papers/w24877 — consultada 2026-12-09 (ficha).
4. Fieberg, C., Liedtke, G., Poddig, T., Walker, T., Zaremba, A. — *A Trend Factor for the Cross Section of Cryptocurrency Returns*. Journal of Financial and Quantitative Analysis, publicado 2025. Paper revisado por pares, acceso abierto. https://www.cambridge.org/core/journals/journal-of-financial-and-quantitative-analysis/article/trend-factor-for-the-cross-section-of-cryptocurrency-returns/4C1509ACBA33D5DCAF0AC24379148178 — consultada 2026-12-09.
5. Detzel, A., Liu, H., Strauss, J., Zhou, G., Zhu, Y. — *Learning and predictability via technical analysis: Evidence from bitcoin and stocks with hard-to-value fundamentals*. Financial Management 50(1), 2021. Paper revisado por pares. https://econpapers.repec.org/RePEc:bla:finmgt:v:50:y:2021:i:1:p:107-137 — consultada 2026-12-09 (ficha).
6. Hudson, R., Urquhart, A. — *Technical trading and cryptocurrencies*. Annals of Operations Research 297, 2021. Paper revisado por pares. https://link.springer.com/article/10.1007/s10479-019-03357-1 — consultada 2026-12-09 (ficha).
7. Zarattini, C., Pagani, A., Barbon, A. — *Catching Crypto Trends*. Swiss Finance Institute Research Paper 25-80 (SSRN 5209907), 2025. Working paper de institución reconocida (Swiss Finance Institute). **La afiliación de los autores no está confirmada** (se mencionó Concretum Group por una página promocional; no verifiqué ninguna afiliación). https://abarbon.com/papers/catching-crypto-trends y https://ideas.repec.org/p/chf/rpseri/rp2580.html — consultadas 2026-12-09 (solo resumen).
8. Shen, D., Urquhart, A., Wang, P. — *Bitcoin intraday time-series momentum*. Financial Review, 2022. Paper revisado por pares. https://centaur.reading.ac.uk/100181 — vía resultados de búsqueda; el sitio bloqueó la lectura directa.
9. Wen, Z., Bouri, E., Xu, Y., Zhao, Y. — *Intraday return predictability in the cryptocurrency markets: Momentum, reversal, or both*. North American Journal of Economics and Finance 62, 2022. Paper revisado por pares. https://ideas.repec.org/a/eee/ecofin/v62y2022ics1062940822000833.html — consultada 2026-12-09 (resumen).
10. Chen, K.-Y., Chen, K.-H., Jang, J.-S. R. — *Dynamic Grid Trading Strategy: From Zero Expectation to Market Outperformance*. arXiv:2506.11921, 2025. Preprint con autores identificables, 7 páginas, no revisado por pares (a verificar). https://arxiv.org/abs/2506.11921 y https://arxiv.org/html/2506.11921 — consultada 2026-12-09 (texto en HTML).
11. Borri, N., Liu, Y., Tsyvinski, A., Wu, X. — *Cryptocurrency as an Investable Asset Class: Coming of Age*. arXiv:2510.14435, 2025. Revisión (preprint) de autores de RFS/JF. https://arxiv.org/abs/2510.14435 — consultada 2026-12-09 (HTML parcial: leí los primeros 100.000 de 134.000 caracteres).
12. Fil, J., Kristoufek, L. — *Pairs trading in cryptocurrency markets*. IEEE Access, 2020. Paper revisado por pares. https://doaj.org/article/8fbfa5ffeaae44a5a4c635f23f5ca05c — consultada 2026-12-09 (resumen).
13. Grande et al. — artículo sobre pares con exponente de Hurst en cripto. Mathematics (MDPI) 12(18), 2024. **Solo ficha de buscador; autores no verificados**, título exacto no confirmado: no usar como base. https://mdpi.com/2227-7390/12/18/2911 — consultada 2026-12-09.
14. Schmeling, M., Schrimpf, A., Todorov, K. — *Crypto carry*. BIS Working Paper 1087, abril 2023. Working paper de organismo internacional; la revisión de octubre 2025 **no está confirmada** (la página muestra solo abril 2023). https://www.bis.org/publ/work1087.htm — consultada 2026-12-09.
15. Taranto, D. E. et al. — modelos estocásticos de grid trading bidireccional. Journal of Mathematics and Statistics Science Publications (JMSSP) 2020 y 2021. Revista de menor perfil; solo leí el resumen de un buscador. **Sin verificar: no se usa como apoyo en el informe.** https://research.usq.edu.au/download/d9e517380a282a0aa0567cd8a082545d5e438d12f3d00f0b4c6147f1b92efc8b/818934/jmssp.2021.22.29.pdf — **no se pudo abrir** (HTTP 405).
16. Binance Support — *What is Futures Grid Trading?* Documentación oficial, actualizada 2026-11-23. Fórmula citada: la de la grilla aritmética "higher". https://www.binance.com/en/support/faq/f4c453bab89648beb722aa26634120c3 — vía TB-3, consultada 2026-12-08.
17. Constantinides, G. M. — *A Note on the Suboptimality of Dollar-Cost Averaging as an Investment Policy*. Journal of Financial and Quantitative Analysis 14(2), 1979. Paper revisado por pares. https://econpapers.repec.org/RePEc:cup:jfinqa:v:14:y:1979:i:02:p:443-450_00 — consultada 2026-12-09 (ficha).
18. Williams, D. — *Probability with Martingales*, Cambridge University Press, 1991; Durrett, R. — *Probability: Theory and Examples*, Cambridge University Press. Libros de referencia sobre el teorema de parada opcional; **no los consulté en esta sesión** (no verifiqué capítulo ni teorema). Antes se citaban apuntes docentes de arXiv (2003.01902), de confianza baja, que ya no se usan como base.
19. Harvey, C. R., Liu, Y., Zhu, H. — *… and the Cross-Section of Expected Returns*. Review of Financial Studies 29(1), 2016 (NBER WP 20592). Paper revisado por pares. https://www.nber.org/papers/w20592 — consultada 2026-12-09 (resumen).
20. Bailey, D. H., López de Prado, M. — *The Deflated Sharpe Ratio: Correcting for Selection Bias, Backtest Overfitting and Non-Normality*. Journal of Portfolio Management, 2014. Paper de revista. https://papers.ssrn.com/abstract=2460551 — consultada 2026-12-09 (solo resumen de buscador; SSRN bloqueó).
21. Bailey, D. H., Borwein, J. M., López de Prado, M., Zhu, Q. J. — *The Probability of Backtest Overfitting*. Journal of Computational Finance 20(4), 2017. Paper revisado por pares. https://papers.ssrn.com/abstract=2326253 — consultada 2026-12-09 (resumen).
22. Lo, A. W. — *The Statistics of Sharpe Ratios*. Financial Analysts Journal 58(4), 2002. Paper de revista. https://econpapers.repec.org/RePEc:taf:ufajxx:v:58:y:2002:i:4:p:36-52 — consultada 2026-12-09 (ficha).
23. Benhamou, E. — *Connecting Sharpe ratio and Student t-statistic, and beyond*. arXiv:1808.04233, 2018. Preprint con autor identificable; se cita solo para la t no centrada de √n·SR (las fórmulas del Sharpe son las de Lo 2002). https://arxiv.org/abs/1808.04233 — consultada 2026-12-09.
24. Binance — API pública `exchangeInfo`, `ticker/24hr`, `fundingInfo` (fapi.binance.com), 2026-12-08. Fuente primaria. Vía TB-2 y TB-4.
25. Man AHL (Man Institute) — *The Need for Speed in Trend-Following Strategies*, enero 2023. Investigación de una gestora institucional, no revisada por pares; resultados hipotéticos. https://www.man.com/insights/need-for-speed-trend-following — consultada 2026-12-09 (página abierta: 4-ene-2023, backtest 1995–ago. 2022, costos de una cartera de USD 5.000 M; la tabla con cifras no cargó).
26. Rzym, A., Abou Zeid, T. (Man AHL) — *In Crypto We Trend*, 19 dic. 2024. Investigación institucional, no revisada por pares. https://www.man.com/maninstitute/in-crypto-we-trend — consultada 2026-12-09 (texto leído; cifras solo en gráficos; resultados hipotéticos).
27. Lo, A. W., Mamaysky, H., Wang, J. — *Foundations of Technical Analysis*. Journal of Finance 55(4), 2000 (NBER WP 7613). Paper revisado por pares. https://www.nber.org/papers/w7613 — consultada 2026-12-09 (resumen).
28. Liu, Y., Tsyvinski, A., Wu, X. — *Common Risk Factors in Cryptocurrency*. Journal of Finance 77(2), 2022. Paper revisado por pares. https://econpapers.repec.org/RePEc:bla:jfinan:v:77:y:2022:i:2:p:1133-1177 — consultada 2026-12-09 (ficha; contexto del momentum transversal).
