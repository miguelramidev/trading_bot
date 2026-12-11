# Planilla "Backtest de estrategia"

Transcripción de `planilla-backtest.xlsx` (hecha leyendo el XML del .xlsx, sin abrirlo en Excel). Si difiere del original, manda el original.

La planilla tiene cuatro pestañas, en este orden: **Resumen**, **Configuración**, **Operaciones** y **Grids**.

**Estado:** no tiene operaciones ni grids cargados. Las columnas de entrada de Operaciones (2 a 301) y de Grids (2 a 200) están vacías; todas las métricas de Resumen dan 0 (el capital final da 1000).

Convención de la planilla (texto de Configuración): celdas amarillas = las completa el usuario; grises = se calculan solas.

## Configuración

Parámetros fijos (columna A = nombre, columna B = valor):

| Celda | Parámetro | Valor |
| --- | --- | --- |
| B3 | Capital inicial (USDT) | 1000 |
| B4 | Riesgo por operación (%) | 0,01 (1%, guardado como fracción) |
| B5 | Comisión por lado (%) | 0,0005 (0,05%, guardado como fracción) |
| B6 | Estrategia | Tendencia 1h (EMA 50/200 + ADX) con entrada por RSI y stop por ATR |
| B7 | Par / Temporalidad | BTCUSDT 15m (tendencia leída en 1h) |
| B8 | Stop = ATR x | 2 |
| B9 | Objetivo (R) | 2 |
| B16 | Grid: stop loss (% del capital del grid) | -0,015 (-1,5%) |
| B17 | Grid: take profit (% del capital del grid) | 0,03 (3%) |
| B18 | Apalancamiento máximo | 5 |

Notas escritas en la pestaña:

- A10: "Celdas amarillas = las completas tú. Grises = se calculan solas."
- A11: "Comisión por lado: Binance Futuros ~0,05% taker / 0,02% maker. Se cobra al entrar y al salir."
- A12: "Resultado en R = ganancia neta / riesgo de la operación. +2R = ganaste el doble de lo que arriesgabas."
- A14: enlace "Reglas completas de la estrategia (documento)" a un Google Doc (https://docs.google.com/document/d/1pZzU9iYOVq5h87WaEBTzY4HjF8M_yVucq87ANgsFAwQ/edit). No se leyó: es privado.

Qué usa cada parámetro:

- B3, B4, B5, B8, B9 y B18 los usan fórmulas de Operaciones (ver abajo) y de Resumen (B3).
- B16 y B17 (SL y TP del grid) **no los usa ninguna fórmula**: son solo referencia.
- B6 y B7 solo alimentan el título de Resumen (A2).

## Operaciones

Una fila por operación; las filas 2 a 301 (hasta 300 operaciones) traen las fórmulas. Los encabezados, en orden (fila 1, columnas A a Z). "Entrada" = carga manual del usuario.

| Col | Encabezado | Qué es | Fórmula en palabras |
| --- | --- | --- | --- |
| A | `#` | Número de operación | Fórmula: si Precio entrada (E) está vacío, vacío; si no, número de fila menos 1. |
| B | `Fecha` | Fecha de la operación | Entrada. |
| C | `Dirección` | Long o Short | Entrada, lista: `Long`, `Short`. |
| D | `Tipo de mercado` | Contexto del momento | Entrada, lista: `Alcista`, `Bajista`, `Lateral`. |
| E | `Precio entrada` | Precio de entrada | Entrada. |
| F | `Stop loss` | Precio del stop realmente usado | Entrada. |
| G | `Precio salida` | Precio de salida | Entrada. |
| H | `¿Respeté las reglas?` | Si la operación cumplió las reglas | Entrada, lista: `Sí`, `No`. |
| I | `Notas` | Texto libre | Entrada. |
| J | `Riesgo $` | Dólares arriesgados en la operación | Si E está vacío, vacío; si no, Capital inicial (Configuración B3) × Riesgo por operación (B4). Siempre sobre el capital inicial, no sobre el capital actual. |
| K | `Tamaño (unidades)` | Tamaño de la posición en unidades de BTC | Si E o F están vacíos, o E = F, vacío; si no, Riesgo $ (J) / valor absoluto de (E − F). |
| L | `Resultado bruto $` | Resultado antes de comisiones | Vacío si faltan E, G o el tamaño. Short: (E − G) × K. Long (cualquier otro valor de C): (G − E) × K. |
| M | `Comisiones $` | Comisiones de entrada y salida | Si L está vacío, vacío; si no, K × (E + G) × Comisión por lado (B5). |
| N | `Resultado neto $` | Resultado después de comisiones | L − M. |
| O | `Resultado en R` | Resultado en múltiplos del riesgo | N / J. |
| P | `Capital` | Capital acumulado | Fila 2: Capital inicial (B3) + N. Desde la fila 3: capital de la fila anterior (o B3 si está vacío) + N. |
| Q | `Pico de capital` | Máximo capital alcanzado | Máximo entre el pico anterior (o B3 en la primera fila) y P. |
| R | `Drawdown %` | Caída desde el pico, como fracción (negativa o 0) | (P − Q) / Q. |
| S | `Racha de pérdidas` | Pérdidas seguidas hasta esa fila | Si N < 0: racha anterior + 1; si no (ganancia o cero): 0. Fila 2: 1 si N < 0, si no 0. |
| T | `ADX 1h al entrar` | ADX de 1h en la entrada | Entrada. Formato condicional: se marca si es menor a 25. |
| U | `RSI 15m al entrar` | RSI de 15m en la entrada | Entrada. |
| V | `ATR al entrar` | ATR de 15m en la entrada | Entrada. |
| W | `Stop sugerido (ATR)` | Stop de la variante A | Si E o V están vacíos, vacío. Short: E + V × (Stop = ATR x, B8). Long: E − V × B8. |
| X | `Objetivo sugerido` | Precio objetivo a Objetivo (R) veces el stop sugerido | Short: E − (W − E) × Objetivo (B9). Long: E + (E − W) × B9. Se calcula sobre el stop sugerido (W), no sobre el stop cargado (F). |
| Y | `Test (mes)` | Bloque de prueba | Entrada, lista: `Test 1: 6 ago al 6 sep`, `Test 2: 6 nov al 6 dic`, `Test 3: 6 jul al 6 ago`, `Test 4: 6 jun al 6 jul`, `Test 5: 6 sep al 6 oct`, `Test 6: 6 oct al 6 nov`. |
| Z | `Apalancamiento necesario` | Apalancamiento que pide la operación | K × E / Capital inicial (B3). Formato condicional: se marca si supera Apalancamiento máximo (B18, 5). |

Formatos condicionales adicionales: N (resultado neto) se pinta distinto si es mayor a 0.

## Grids

Una fila por grid; las filas 2 a 200 (hasta 199 grids) traen las fórmulas. Encabezados en orden (fila 1, columnas A a O):

| Col | Encabezado | Qué es | Fórmula en palabras |
| --- | --- | --- | --- |
| A | `#` | Número de grid | Si Apertura (B) está vacía, vacío; si no, número de fila menos 1. |
| B | `Apertura (fecha y hora)` | Cuándo se abrió | Entrada. |
| C | `Cierre (fecha y hora)` | Cuándo se cerró | Entrada. |
| D | `ADX 1h al abrir` | ADX de 1h al abrir | Entrada. Formato condicional: se marca si es 20 o más. |
| E | `Máximo 24-48 h` | Techo del rango | Entrada. |
| F | `Mínimo 24-48 h` | Piso del rango | Entrada. |
| G | `Ancho del rango %` | Ancho relativo del rango | Si E o F están vacíos, vacío; si no, (E − F) / F. |
| H | `Niveles` | Cantidad de niveles del grid | Entrada. |
| I | `Apalancamiento` | Apalancamiento usado | Entrada. |
| J | `Capital del grid $` | Capital puesto en el grid | Entrada. |
| K | `Resultado $` | Resultado del grid en USDT | Entrada (no se calculan comisiones). |
| L | `Resultado %` | Resultado sobre el capital del grid | Si J o K están vacíos, vacío; si no, K / J. Formato condicional: K y L se pintan según el signo de L. |
| M | `Motivo de cierre` | Por qué cerró | Entrada, lista: `TP`, `SL`, `Cierre manual (ruptura)`, `Cierre manual (otro)`. |
| N | `Duración (horas)` | Duración del grid | Si B o C están vacíos, vacío; si no, (C − B) × 24. |
| O | `Notas` | Texto libre | Entrada. |

## Resumen

Todas las métricas leen las filas 2 a 301 de Operaciones (o 2 a 1000 de Grids). A2 es un título armado con Configuración B6 y B7.

### Métricas de la estrategia de tendencia (A3 a C19)

Columnas: Métrica / Valor / Cómo leerla.

| Celda | Métrica | Cómo se calcula | Cómo leerla (texto de la planilla) |
| --- | --- | --- | --- |
| B4 | Operaciones cerradas | Cuenta de celdas con número en Resultado en R (O). | Apunta a 50–100 como mínimo |
| B5 | Ganadoras | Cuenta de O mayor a 0. | |
| B6 | Perdedoras | Cuenta de O menor a 0. | |
| B7 | Tasa de acierto | Ganadoras / Operaciones cerradas (0 si no hay). | Sola no dice nada: mírala junto al R promedio |
| B8 | Ganancia promedio (R) | Promedio de los O mayores a 0. | |
| B9 | Pérdida promedio (R) | Promedio de los O menores a 0 (queda negativa). | |
| B10 | Expectativa por operación (R) | Promedio de todos los O. | LA MÁS IMPORTANTE: tiene que ser positiva |
| B11 | Resultado total (R) | Suma de O. | |
| B12 | Profit factor | Suma de Resultado neto $ (N) positivos / valor absoluto de la suma de N negativos (0 si no hay). Es en dólares, no en R. | > 1,3 es razonable; > 2 sospecha de sobreajuste |
| B13 | Resultado neto $ | Suma de N. | |
| B14 | Comisiones pagadas $ | Suma de Comisiones $ (M). | |
| B15 | Capital final $ | Si no hay operaciones, Capital inicial; si no, Capital inicial + Resultado neto $ (B13). | |
| B16 | Rentabilidad % | Resultado neto $ / Capital inicial. | |
| B17 | Drawdown máximo | Mínimo de Drawdown % (R) (el valor más negativo). | La peor caída desde un pico: ¿la aguantarías en real? |
| B18 | Peor racha de pérdidas | Máximo de Racha de pérdidas (S). | Prepárate mentalmente para el doble de esto |
| B19 | % de operaciones respetando reglas | Cantidad de `Sí` en ¿Respeté las reglas? (H) / cantidad de celdas no vacías de H. | Si es < 90%, los números no reflejan tu estrategia |

### Por tipo de mercado (A22 a E26)

Filas `Alcista`, `Bajista`, `Lateral` (según Tipo de mercado, D). Columnas:

- **Operaciones:** cuenta de filas con ese tipo y un valor en O.
- **Tasa de acierto:** filas con ese tipo y O mayor a 0, dividido por Operaciones.
- **Expectativa (R):** promedio de O de ese tipo.
- **Total (R):** suma de O de ese tipo.

### Grids en mercado lateral (A28 a C36)

| Celda | Métrica | Cómo se calcula | Cómo leerla |
| --- | --- | --- | --- |
| B30 | Grids cerrados | Cuenta de números en Resultado % (L de Grids). | |
| B31 | Grids con ganancia | Cuenta de L mayor a 0. | |
| B32 | Resultado total $ | Suma de Resultado $ (K de Grids). | |
| B33 | Resultado promedio por grid % | Promedio de L (0 si no hay grids cerrados). | Tiene que ser positivo después de comisiones |
| B34 | Cerrados por TP | Cuenta de Motivo de cierre (M) igual a `TP`. | |
| B35 | Cerrados por SL | Cuenta de M igual a `SL`. | Si son muchos, revisar las condiciones de apertura |
| B36 | Cierres manuales | Cuenta de M que empieza con `Cierre manual`. | |

### Por test (mes del replay) (A38 a E45)

Una fila por cada uno de los seis tests (A40 a A45: `Test 1: 6 ago al 6 sep`, `Test 2: 6 nov al 6 dic`, `Test 3: 6 jul al 6 ago`, `Test 4: 6 jun al 6 jul`, `Test 5: 6 sep al 6 oct`, `Test 6: 6 oct al 6 nov`). Según la columna Test (mes) (Y):

- **Operaciones:** filas de ese test con un valor en O.
- **Tasa de acierto:** filas de ese test con O mayor a 0, dividido por Operaciones.
- **Expectativa (R):** promedio de O de ese test.
- **Total (R):** suma de O de ese test.

## Diferencias con el documento de la estrategia

Observadas al transcribir; no se corrigió nada.

1. **Base del riesgo.** El documento dice "capital × 1%". La planilla calcula el riesgo siempre sobre el capital **inicial** (Configuración B3), no sobre el capital actual: el riesgo no se compone. Lo mismo vale para el apalancamiento necesario (Z), que divide por el capital inicial.
2. **Una sola tasa de comisión.** El documento habla de 0,05% taker y 0,02% maker. La planilla usa un solo valor (0,05%) para entrada y salida; no distingue maker de taker.
3. **Variante B del stop.** El documento define dos variantes (A: 2 ATR; B: último swing de 15m). La planilla solo sugiere la A (columna W). La variante B se carga a mano en `Stop loss`.
4. **Límite de 5x.** El documento dice que con más de 5x la operación no se toma. La planilla solo marca la celda (formato condicional); no la excluye de las métricas.
5. **Límite diario y "una operación a la vez".** El documento los define (3 pérdidas seguidas o 3% en el día; una abierta a la vez). La planilla no los controla: la racha de pérdidas (S) corre sobre toda la serie, no por día, y no hay pérdida diaria. La columna Fecha (B) es una sola fecha (sin hora definida) y la planilla no detecta solapes.
6. **Objetivo.** El objetivo sugerido (X) se calcula sobre el stop sugerido (W, variante A), mientras que el resultado en R usa el precio de salida y el stop cargados (F) para el tamaño. No hay cálculo de si la salida fue por objetivo.
7. **Grid.** El documento fija stop loss -1,5% y take profit +3%; están en Configuración B16 y B17 pero ninguna fórmula los usa. El resultado del grid (K) se carga a mano, sin comisiones calculadas. La planilla marca ADX de apertura mayor o igual a 20, coherente con "ADX menor a 20" del documento; no tiene columna de rango "claro".
8. **Profit factor y umbral extra.** El profit factor de la planilla se calcula con dólares netos (no en R). Su nota "> 2 sospecha de sobreajuste" no está en el documento.
9. **Días de calentamiento.** Dentro del propio documento: el paso 2 de "Cómo se prueba" dice que el replay arranca 12 días antes, y el paso 5 dice 20 días antes. La planilla no lo dice.
10. **Tipo de mercado.** La columna D acepta `Lateral` para operaciones de tendencia; el documento pide una muestra repartida entre alcista, bajista y lateral, pero también dice que con ADX menor a 25 no se opera. La planilla no valida la combinación.
11. **Tests.** Los seis bloques de Test coinciden con los del documento (mismas fechas y mismo orden).
