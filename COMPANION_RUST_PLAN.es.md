# Companion en Rust

Plan para rehacer el Companion de Windows entero en Rust, **empezando por algo que solo lee** y sumando de a una función. Reemplaza las fases 2 a 5 de [COMPANION_TAURI_PLAN.es.md](COMPANION_TAURI_PLAN.es.md); las fases 0, 1a y 1b siguen sirviendo.

Escrito el 2026-12-31 sobre la 0.2.31-beta.2. **Estado: aprobado el 2026-12-31; hechas las etapas 0, 1 y 2.**

## En corto

- Se va Electron y se va Node. Queda un programa en Rust, más FFmpeg y smartctl.
- El servidor, la web, la app de Android y los marcadores de los discos **no cambian**.
- Son 9 etapas. Las tres primeras no pueden tocar un video; copiar, mover y borrar llegan casi al final.
- Cada etapa se instala, se prueba en una PC real y se puede deshacer. No se empieza la siguiente sin eso.
- El Companion actual sigue funcionando todo el tiempo y va cediendo funciones de a una.

## Por qué

| Comprimido, beta.2 | Hoy | Sin Electron (etapa 4) | Sin Node (etapa 8) |
| --- | --- | --- | --- |
| Electron y su código | 158 MB | 0 | 0 |
| Agente en Node | 37 MB | 37 MB | 0 |
| FFmpeg | 74 MB | 74 MB | 74 MB |
| Velopack, smartctl | 4 MB | 4 MB | 4 MB |
| Companion en Rust | 0 | ~5 MB | ~5 MB |
| **Total** | **273 MB** | **~120 MB** | **~83 MB** |

La primera columna está medida en el portable publicado; las otras son la resta más 5 MB supuestos para el programa nuevo. Se vuelven a medir en cada etapa. Los 45 MB del plan de Tauri son de antes de incluir FFmpeg.

También se gana un solo programa que mantener al día (hoy cada parche de Node o de Chromium obliga a publicar), menos memoria, y algo que Node no permite: **cancelar de verdad una lectura trabada** en un sector dañado (`CancelSynchronousIo`). Hoy se abandona y el hilo queda ocupado.

**Lo que no se promete:** escaneos o traslados mucho más rápidos. Ahí mandan el disco y FFmpeg.

## Reglas que no se negocian

1. **Un archivo solo se quita de un lugar cuando hay otra copia verificada (SHA-256, releída del disco) y el servidor ya registró ese paso.** Es la regla actual de `transfer-engine.ts` y pasa igual.
2. **Ante la duda, no se toca.** Un error, un dato que falta o un disco que no se reconoce terminan en «no hice nada», nunca en un borrado.
3. **Las etapas de solo lectura no pueden escribir en un disco, y se comprueba.** Las funciones de escribir, renombrar y borrar viven en un módulo aparte que el Lector no incluye, y la CI falla si alguien las usa fuera de él (`disallowed-methods` de clippy). Los videos se abren solo para lectura y compartidos, para no estorbar al Companion actual ni a la expulsión del disco.
4. **Igual que hoy o explicado.** Toda diferencia con el motor actual es un fallo hasta que se entienda. Si es una mejora, se anota y se decide.
5. **Siempre hay vuelta atrás.** Los archivos de estado conservan su formato y la credencial actual no se borra hasta la última etapa.

## Cómo queda por dentro

En `apps/companion/`, un workspace de Rust:

| Parte | Qué hace | Puede escribir en discos |
| --- | --- | --- |
| `core` (núcleo) | Rutas seguras, marcadores, recorrido, estado del escaneo, comparación de movimientos, capturas y huellas, textos en dos idiomas | No |
| `server` (servidor) | Llamadas a `/api/agent/…` y el canal remoto | No |
| `mover` | Copiar con verificación, trasladar, borrar, escribir marcadores | **Sí, y es el único** |
| `reader` (Lector) | El programa de las etapas 1 y 2 | No: no incluye `mover` |
| `companion` | El programa final: bandeja, ventanas y agente | A través de `mover` |

**Decisiones técnicas** (versiones estables al 2026-12-31):

- **Un ejecutable, dos procesos:** la bandeja y el agente, como hoy. Si el agente se cae, la bandeja lo dice y lo vuelve a levantar.
- **Hilos normales, sin motor asíncrono.** Hay pocas tareas a la vez y las lecturas de disco bloquean igual. Es más fácil de leer y de cancelar.
- **Ventanas:** las mismas páginas de *Configuración* y *Actividad* que ya sirve el agente (fase 1b), en WebView2 (`webview2-com`). Solo gasta memoria mientras una ventana está abierta. Rehacerlas dibujadas a mano, como en restat, sería mucho trabajo sin ganancia para una pantalla de formularios.
- **Bandeja:** Win32 directo (`windows-sys`), como en restat.
- **Red:** `ureq` + `rustls` con los certificados de Windows, y `tungstenite` para el canal remoto.
- **Actualizaciones:** el crate `velopack` (1.2.161), con el mismo identificador de paquete y el mismo nombre de ejecutable. Todavía trae `zip` 8.6, con una alerta crítica corregida en la 9.0.5: hay que resolverlo antes de publicar la etapa 4.
- **Sin firma de código**, como hoy.

## Cómo conviven los dos

El Companion actual ya está partido en piezas que se hablan por un contrato: la bandeja y el agente (`/tray/…`, `/ui/…`, líneas `@@videocat-…` y 11 pedidos). Eso permite cambiar una por vez:

- **Etapa 3:** el agente de Node sigue mandando, pero le encarga el escaneo al programa en Rust.
- **Etapa 4:** la bandeja en Rust reemplaza a Electron y sigue usando el agente de Node.
- **Etapas 5 a 7:** las demás funciones pasan de a una.
- **Etapa 8:** el agente también es Rust y Node se va.

Cada función nueva trae un interruptor en *Configuración*, **Motor: actual / nuevo**, para volver atrás sin reinstalar. Mientras conviven, el instalador pesa unos megas más, no menos.

## Etapas

### Etapa 0 · Cimientos

- Workspace, CI en Linux y Windows, licencias y SBOM.
- **Colección de prueba** que se genera sola: videos sanos, cortados, con huecos, sin imagen, con extensiones y códecs distintos; nombres con tildes, emoji y rutas de más de 260 caracteres; fechas con fracciones de milisegundo.
- **Comparador:** corre el motor actual y el nuevo sobre la misma carpeta y dice cada diferencia.
- El contrato con el servidor por escrito ([CONTRACT.md](apps/companion/CONTRACT.md)): todas las direcciones, cuáles cambian algo y en qué etapa entran. Los ejemplos reales de cada pedido se agregan al llegar a su etapa; ya están los de un escaneo.

**Lista cuando:** el comparador detecta una diferencia puesta a propósito.

**Estado (2027-01-01):** hecha; pasa en el Windows de GitHub, que encontró dos diferencias que Wine escondía (los saltos de línea de FFmpeg y las fechas anteriores a 1970), ya corregidas. El comparador escanea 22 videos de prueba con el Companion actual y con el motor nuevo: fechas, tamaños, metadatos, mensajes, huellas y los bytes de las 206 capturas coinciden, y ve las 10 diferencias plantadas.

### Etapa 1 · Lector suelto

Un `.zip` que se descomprime y se abre: **sin instalar, sin red y sin permisos de administrador**. Usa el FFmpeg del Companion instalado.

- Muestra los discos con marcador, espacio y cantidad de videos.
- Compara los videos que encuentra con lo que el Companion actual tiene anotado (`scan-state.json`): cuántos coinciden, cuáles son nuevos y cuáles faltan.
- Toma una muestra de videos y saca metadatos, 15 capturas y huella con **los dos motores**, para comparar resultados y tiempos.
- Deja un informe en su propia carpeta y un botón para copiarlo **sin nombres ni rutas**.

**Prueba en la PC:** cerrar los traslados o hacerlo en un rato tranquilo, abrirlo, elegir un disco y copiar el informe. Incluir el video de 45:27 y el disco con sectores dañados.

**Lista cuando:** en un disco completo coinciden todos los videos, tamaños y fechas, y en la muestra los metadatos y las huellas son idénticos.

**Estado (2027-01-01):** hecha. Dos discos reales completos coincidieron, y en otro con sectores dañados el Lector distinguió lo que el escaneo todavía no había terminado.

### Etapa 2 · Lector conectado

El mismo programa, con pedidos al servidor que **solo consultan**: el índice del catálogo y las colas de capturas y huellas.

- Responde «si escaneara ahora, ¿qué haría?»: tantos nuevos, tantos movidos de carpeta, tantos por releer.
- Lee la credencial actual sin modificarla (la cifró Electron con DPAPI). Así se prueba temprano la parte más delicada de la etapa 4. Está junto al `.env`, en `%APPDATA%\@videocat\agent-windows` (Electron usa el nombre del paquete, no el del producto).
- La lista de direcciones permitidas está escrita en el código; cualquier otra se rechaza.

**Prueba en la PC:** con el disco conectado, «Pronosticar escaneo»; dejar que el Companion lo escanee; «Comprobar pronóstico». Para los videos nuevos y la carpeta renombrada conviene pausar el disco antes del cambio y reanudarlo después de pronosticar, así el Companion no se adelanta.

**Lista cuando:** su pronóstico coincide con lo que hace el Companion actual en el escaneo siguiente, en tres escaneos: sin cambios, con videos nuevos y con una carpeta renombrada.

**Estado (2027-01-02):** hecha. En un disco real acertó los tres: sin cambios (1.674 videos), con 4 nuevos y con una carpeta renombrada de 437, que no se releyó. `tools/forecast.mjs` repite en cada cambio 13 pronósticos contra el Companion actual (12 en Windows, con la credencial cifrada por Electron).

### Etapa 3 · Escaneo de verdad

Primera función real, dentro del Companion instalado (beta). **Escribe en el catálogo, no en los discos.**

- Escaneo completo: capturas, huellas, movimientos de carpeta, archivos en riesgo, videos que todavía se están copiando y disco ocupado.
- Mismo `scan-state.json`, guardado de forma que un corte de luz no lo deje a medias (hoy se escribe directo encima).
- Si el motor nuevo falla, el actual sigue con ese escaneo y hace los siguientes hasta que se reinicie el Companion, y *Actividad* lo dice.

**Prueba en la PC:** dos semanas con el motor nuevo en uno o dos discos y el actual en los demás.

**Lista cuando:** ningún disco se vuelve a escanear entero sin motivo, no aparecen videos «faltantes» falsos y el catálogo queda igual al volver al motor actual.

**Estado (2027-01-02):** el motor está escrito y se elige disco por disco en *Configuración → Avanzado*. En las pruebas, los dos motores escanean el mismo disco y mandan y anotan lo mismo en 14 escaneos seguidos y con los 22 videos raros de la colección; también se prueba que el nuevo aguante un cierre forzado, un disco desconectado, el servidor caído y un archivo que no responde. En la PC, con la beta 0.2.32-beta.1, escaneó dos discos reales sin diferencias: sin cambios, con videos nuevos y con archivos renombrados. Con eso se sigue adelante sin esperar las dos semanas; el motor nuevo queda en uso mientras tanto.

### Etapa 4 · Bandeja y ventanas: se va Electron

- Ícono con su animación y acento, tooltip, menú, notificaciones, una sola instancia, inicio con Windows.
- Ventanas en WebView2, elegir carpetas, portapapeles y los 11 pedidos del agente.
- Supervisión del agente: reinicio con espera creciente y cierre si la bandeja desaparece.
- Credencial: se usa la misma de Electron, en su archivo y con su formato (la protege DPAPI), y solo se escribe al emparejar. Así se puede ir y volver entre los dos Companion sin emparejar otra vez. Si no se puede leer, se pide emparejar con un código.
- Las ventanas llevan la barra de título de Windows, del color de la página, en vez de botones dibujados encima.
- Actualización desde la versión con Electron, ya probada en la fase 0 con otro ejecutable.
- Si falta WebView2, se ofrece instalarlo.

**Lista cuando:** se actualiza desde la estable sin volver a emparejar, también se puede volver a la anterior, y una semana de uso sin cierres. Se miden instalador y memoria.

**Estado (2027-01-02):** el programa está escrito, todavía sin instalador. Con el agente real pasan 20 pruebas en Linux (menú, pedidos de las ventanas, emparejamiento, agente caído, cierre forzado), y en Wine se ven el ícono, el menú y los avisos. Falta comprobar en un Windows real las ventanas, la credencial de ida y vuelta con Electron y la memoria (`tools/desktop.mjs`), y después el instalador y las actualizaciones, que esperan una versión de Velopack con zip 9.0.5 o posterior.

### Etapa 5 · Reproducción remota y salud de discos

Siguen siendo lecturas de los discos.

- Canal remoto: abrir, leer por tramos, soltar el archivo a los 30 s sin uso para poder expulsar el disco, y remux.
- Latido, actividad, espacio libre y acento del ícono.
- Salud de discos con smartctl, con los mismos scripts de PowerShell.
- Abrir archivo y abrir carpeta desde la web.

**Lista cuando:** ver un video desde el teléfono con saltos y pausas largas funciona igual, y se puede expulsar el disco después.

### Etapa 6 · Descargas

Primera que **crea** archivos, pero solo en la carpeta de descargas y nunca encima de uno existente.

- Cola, prioridad sobre los traslados, progreso, videos de buckets S3 y qué pasa si se corta a la mitad.

**Lista cuando:** 20 descargas seguidas quedan idénticas al original, con un corte de red, un disco desconectado y un cierre forzado en el medio.

### Etapa 7 · Traslados y borrados

La delicada, en cuatro pasos, cada uno con visto bueno:

1. **Ensayo:** el motor actual hace el trabajo; el nuevo mira el mismo pedido y anota qué habría hecho. Se comparan las decisiones.
2. **Carpeta de prueba:** traslados y borrados reales sobre copias, en un disco sin nada valioso.
3. **Un disco real**, con el resto en el motor actual.
4. **Todos.**

Pruebas propias de esta etapa:

- Cerrar el programa a la fuerza en **cada punto** entre copiar, verificar, avisar y borrar, y comprobar que siempre queda al menos una copia completa. Las pruebas actuales ya simulan esos puntos; se suma matar el proceso de verdad.
- Disco desconectado, lleno, en solo lectura y con lecturas que no responden.
- Archivo que cambia mientras se copia, destino ocupado y archivo idéntico ya presente.
- Servidor que no responde justo después de copiar o de borrar.

**Mejora incluida:** al poner la copia en su lugar se usará un renombrado que **falla si ya hay un archivo con ese nombre**. Hoy se comprueba antes, y queda un instante en el que podría aparecer otro.

**Lista cuando:** ninguna diferencia sin explicar en el ensayo, todas las pruebas de corte en verde y un mes de uso real sin un archivo perdido ni una copia dudosa.

### Etapa 8 · Se va Node

- El agente completo en Rust; se retiran los interruptores y el motor anterior.
- Versión estable, documentación, sitio y novedades.
- Evaluar un FFmpeg recortado a lo que se usa. Es casi todo el peso que queda, pero compilarlo y mantenerlo al día pasaría a ser trabajo nuestro.
- Se conserva el último instalador con Electron para volver atrás. Lo viejo (`apps/agent-windows`, `apps/companion-tauri`) se borra solo con visto bueno.

## Detalles del motor actual que hay que copiar tal cual

Cada uno lleva su prueba desde la etapa 0. Si se escapa uno, se nota en miles de videos.

| Detalle | Qué pasa si no |
| --- | --- |
| La fecha se guarda en milisegundos **redondeados** (123,6 → 124), y se compara exacta | Todos los discos se escanean enteros de nuevo |
| Rutas relativas con `/`, tildes tal como están en el disco | Videos duplicados o «faltantes» |
| Se saltan `$RECYCLE.BIN` y `System Volume Information`; una carpeta sin permiso marca el escaneo como incompleto | Videos dados por perdidos |
| Mismos comandos de FFmpeg y mismos segundos para las 15 capturas | Las huellas no coinciden: fallan los duplicados y la verificación antes de borrar |
| La captura rescatada después de un daño queda fuera de la huella | Se rechazan borrados válidos |
| 30 s sin un byte: el archivo se deja y queda 30 días en riesgo | Un disco dañado traba todo |
| 5 % libre en el disco local y 256 MB en el destino | Discos llenos |
| Un marcador nunca se pisa; una unidad se reconoce por él, no por la letra | Un disco toma el catálogo de otro |
| Las descargas van antes que los traslados; «Detener» termina el archivo en curso | Cambia lo que se espera desde la web |
| Las ventanas y `/tray/` revisan token, `Host` y `Origin` | Una página web podría manejar el Companion |

## Cómo se prueba

- **Cada cambio:** pruebas del núcleo en Linux y en Windows, y el comparador contra el motor actual.
- **Contra el servidor real** en Docker con una base desechable, no contra respuestas inventadas.
- **Ventana y bandeja:** Wine, como en restat, y el Windows de GitHub. Las páginas se prueban en un navegador, como ahora.
- **Uso real:** la PC de Rolo, con una lista corta de pasos por etapa.

## Riesgos

| Riesgo | Cómo se cubre |
| --- | --- |
| Perder un archivo | Traslados y borrados al final, con ensayo previo, pruebas de corte y disco de prueba |
| Un caso raro que solo está en el código viejo | Se pasan una por una las pruebas actuales; el comparador corre sobre discos reales |
| Dos motores que se separan | El Companion actual solo recibe arreglos mientras dura el cambio; las funciones nuevas esperan o van en los dos |
| El servidor también lee videos (buckets S3) con el código actual | Ese código se queda en TypeScript. La colección de prueba lo revisa junto con el de Rust, así una captura sale igual en los dos |
| Antivirus que desconfía de un programa nuevo | Aparece ya en la etapa 1, sin instalar nada |
| WebView2 ausente | Se detecta y se ofrece instalarlo |
| Se corta el proyecto a la mitad | Cada etapa deja un Companion completo y utilizable |

## Antes de empezar

1. Fijar el FFmpeg de fin de diciembre (`autobuild-2026-12-31-12-43`, ya publicado): el de la beta 2 deja de poder descargarse en unos días.
2. Probar la beta 2 en la PC y publicar la **0.2.31 estable**. Es la versión contra la que se compara todo.
3. Decidido el 2026-12-31:
   - **Ventanas con WebView2** y las páginas actuales.
   - **Solo Windows**, como el Companion actual. El núcleo compila también en Linux para las pruebas, pero no se publica.
   - **Pausa de funciones nuevas en el Companion** mientras dura el cambio. Los arreglos siguen, y la web y la app no se pausan.
