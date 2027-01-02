// What each release brought, for the people who use VideoCAT: the in-app «Novedades» section
// (views/ChangelogView.tsx) and CHANGELOG.md / CHANGELOG.es.md on GitHub, which `npm run changelog`
// writes from this list (tests/unit/changelog.test.ts fails while they are out of date).
// Newest first. Every release adds its entry here, in both languages; the operator's notes (how
// to upgrade, migrations, settings) stay in OPERATIONS.md.

export type ChangelogProduct = "stack" | "android" | "companion";

export type ChangelogItem = { es: string; en: string };

export type ChangelogEntry = {
  product: ChangelogProduct;
  version: string;
  // YYYY-MM-DD
  date: string;
  prerelease?: boolean;
  items: ChangelogItem[];
};

export const changelogProducts: Record<ChangelogProduct, ChangelogItem> = {
  stack: { es: "Servidor y web", en: "Server and web" },
  android: { es: "App para Android", en: "Android app" },
  companion: { es: "Companion de Windows", en: "Windows Companion" }
};

export const changelog: ChangelogEntry[] = [
  {
    product: "companion",
    version: "0.2.32-beta.1",
    date: "2027-01-02",
    prerelease: true,
    items: [
      { es: "**Motor de escaneo** nuevo, a prueba: en **Configuración → Avanzado** eliges qué discos lo usan. De fábrica, todos siguen con el actual.", en: "A new **scan engine**, on trial: under **Settings → Advanced** you choose which drives use it. Out of the box, all of them stay with the current one." },
      { es: "Puedes volver al motor actual cuando quieras, sin que los videos se lean de nuevo.", en: "You can go back to the current engine at any time, without the videos being read again." },
      { es: "Si el motor nuevo falla, el actual sigue con ese mismo escaneo y **Actividad** lo explica.", en: "If the new engine fails, the current one goes on with that same scan and **Activity** explains it." }
    ]
  },
  {
    product: "companion",
    version: "0.2.31",
    date: "2027-01-01",
    items: [
      { es: "**Configuración** es una ventana nueva: cuatro pestañas, sin botón Guardar. Cada cambio se guarda solo, casi todos se aplican sin reiniciar y cada uno se puede deshacer o volver a su valor de fábrica.", en: "**Settings** is a new window: four tabs and no Save button. Each change is saved by itself, most apply without a restart, and each can be undone or taken back to its factory value." },
      { es: "**Actividad** también es nueva: una línea por cada cosa que pasó, con filtros por tema, avisos y búsqueda. Las revisiones sin novedades quedan en **Detalle**, y **Copiar** se lleva las líneas que ves.", en: "**Activity** is new too: one line for each thing that happened, with filters by topic, warnings and search. Checks that found nothing stay under **Details**, and **Copy** takes the lines you see." },
      { es: "**Iniciar con Windows**, si lo activas en General: queda listo junto al reloj, sin abrir ventanas.", en: "**Start with Windows**, if you turn it on in General: it is ready by the clock, without opening any window." },
      { es: "Puedes poner un disco en pausa mientras se escanea, y el escaneo se detiene enseguida.", en: "You can pause a drive while it is being scanned, and the scan stops at once." },
      { es: "Un video con un tramo dañado en el medio ya no se marca como «cortado»: se sacan también las capturas de la parte sana, y se lee una sola vez hasta que el archivo cambie.", en: "A video with a damaged part in the middle is no longer marked as «cut»: the frames of the good part are taken too, and it is read only once until the file changes." },
      { es: "Copiar y verificar archivos en traslados y descargas es más rápido, y los videos recién copiados a un disco se catalogan sin una pausa por cada uno.", en: "Copying and checking files in transfers and downloads is faster, and videos just copied to a drive are catalogued without a pause for each one." },
      { es: "Los avisos ya no aparecen como errores, y si Windows tiene reservado el puerto del Companion, se usa otro y se explica en una línea.", en: "Warnings no longer show as errors, and if Windows has the Companion's port reserved, another one is used and a line says so." }
    ]
  },
  {
    product: "stack",
    version: "0.2.76",
    date: "2026-12-27",
    items: [
      { es: "Los videos dañados con pocas capturas ya no se vuelven a leer en cada revisión del disco, solo cuando el archivo cambia.", en: "Damaged videos with few frames are no longer read again on every check of the drive, only when the file changes." },
      { es: "Los videos que un Companion anterior marcó como cortados se leen una vez más con la 0.2.31-beta.2 o posterior, que distingue un corte de un tramo dañado en el medio.", en: "Videos an earlier Companion marked as cut are read once more by 0.2.31-beta.2 or later, which tells a cut from a damaged part in the middle." },
      { es: "Si se pierden las capturas de un video dañado o cambias su tamaño, se vuelven a hacer las que se pueden.", en: "If the frames of a damaged video are lost or you change their size, the ones that can be made are made again." }
    ]
  },
  {
    product: "companion",
    version: "0.2.31-beta.2",
    date: "2026-12-27",
    prerelease: true,
    items: [
      { es: "Un video con un tramo dañado en el medio ya no se marca como «cortado»: se sacan también las capturas de la parte sana que sigue.", en: "A video with a damaged part in the middle is no longer marked as «cut»: the frames of the good part after it are taken too." },
      { es: "Si una captura cae en un tramo dañado, se usa la primera imagen sana que sigue, con su minuto real.", en: "When a frame falls in a damaged part, the first good picture after it is used, with its real time." },
      { es: "Un video dañado se lee una sola vez y no se repite en cada revisión, hasta que el archivo cambie.", en: "A damaged video is read only once, not on every check, until the file changes." },
      { es: "**Actividad** lo dice con palabras («1 de 15 capturas no salió: ese tramo del video está dañado») y como aviso, no como error.", en: "**Activity** says it in words («1 of 15 frames could not be read: that part of the video is damaged») and as a warning, not an error." }
    ]
  },
  {
    product: "companion",
    version: "0.2.31-beta.1",
    date: "2026-12-27",
    prerelease: true,
    items: [
      { es: "Los traslados y las descargas copian los archivos en bloques más grandes, así que verificar cada copia tarda menos.", en: "Transfers and downloads copy files in larger blocks, so checking each copy takes less time." },
      { es: "Los videos que acabas de copiar a un disco se catalogan sin una pausa por cada archivo.", en: "Videos you have just copied to a drive are catalogued without a pause for each file." },
      { es: "**Actividad** dice cuánto tardó cada parte de un escaneo o un traslado, y **Copiar tiempos** copia los últimos, sin nombres ni rutas.", en: "**Activity** says how long each part of a scan or a transfer took, and **Copy times** copies the latest ones, without names or paths." },
      { es: "Si el Companion se detiene, **Actividad** lo avisa, muestra las últimas líneas y vuelve sola cuando responde.", en: "If the Companion stops, **Activity** says so, shows the latest lines and comes back by itself when it answers." },
      { es: "Por dentro, las ventanas las sirve el propio Companion y ya no dependen de Electron: es un paso más hacia una versión más liviana.", en: "Inside, the Companion itself serves its windows, which no longer depend on Electron: one more step towards a lighter version." }
    ]
  },
  {
    product: "stack",
    version: "0.2.75",
    date: "2026-12-27",
    items: [
      { es: "Mucho más rápido con catálogos grandes: con 50 000 videos, los contadores y Duplicados responden en unas décimas de segundo en vez de 4 o 5 s, buscar un nombre es casi inmediato y Carpetas y Uso por carpeta descargan una décima parte.", en: "Much faster with large catalogs: with 50,000 videos, the counters and Duplicados answer in a few tenths of a second instead of 4 or 5 s, searching for a name is almost instant, and Carpetas and Uso por carpeta download a tenth of what they did." },
      { es: "La búsqueda de duplicados ya no detiene lo demás mientras trabaja, y los filtros y los discos recomendados ya no fallan con más de 32 000 videos.", en: "The search for duplicates no longer holds everything else up while it works, and the filters and the recommended drives no longer fail with more than 32,000 videos." },
      { es: "Cambiar el PIN de las carpetas privadas o quitar un patrón protegido pide el PIN actual, con un máximo de 6 intentos cada 15 minutos. Agregar patrones no pide nada.", en: "Changing the PIN of the private folders or removing a protected pattern asks for the current PIN, with at most 6 attempts every 15 minutes. Adding patterns asks for nothing." },
      { es: "Sin el PIN, los nombres de las carpetas privadas y de sus videos ya no aparecen en Actividad, Auditoría, Traslados, favoritas ni Administración. Un video que todavía no está en el catálogo se ve como «Nombre oculto» mientras se escanea.", en: "Without the PIN, the names of the private folders and their videos no longer appear in Activity, Auditoría, Traslados, favorites or Administración. A video that is not in the catalog yet shows as «Hidden name» while it is scanned." },
      { es: "El servidor resiste direcciones malformadas y limita las conexiones que no se identifican.", en: "The server withstands malformed addresses and limits connections that do not identify themselves." }
    ]
  },
  {
    product: "stack",
    version: "0.2.74",
    date: "2026-12-19",
    items: [
      { es: "Las carpetas con estrella pueden agrupar solas: con «Agrupar automáticamente», los videos que llevan su nombre o sus palabras clave como palabras completas se suman a un traslado, los que ya están en tus discos y los que vayan llegando.", en: "Starred folders can group on their own: with «Agrupar automáticamente», videos whose names carry the folder's name or keywords as whole words join a transfer, both those already on your drives and the ones that arrive later." },
      { es: "Antes de activarlo ves cuántos videos se suman y cuáles no se mueven solos: favoritas, los que están en otra carpeta con estrella, los que ignoraste y los que coinciden con dos carpetas automáticas.", en: "Before turning it on you see how many videos join and which ones don't move on their own: favorites, those in another starred folder, those you ignored and those that match two automatic folders." },
      { es: "Unas ayudas explican qué hace cada cosa y en qué se diferencian las carpetas favoritas de las carpetas con estrella; Uso por carpeta muestra cuántas favoritas tienes y cuáles son.", en: "Help hints explain what each option does and how favorite folders differ from starred folders; Uso por carpeta shows how many favorites you have and which ones." }
    ]
  },
  {
    product: "stack",
    version: "0.2.73",
    date: "2026-12-19",
    items: [
      { es: "Al cambiar el PIN de las carpetas privadas, se cierran en todos los navegadores y teléfonos que las tenían abiertas, no solo en el que lo cambiaste.", en: "Changing the PIN of the private folders now closes them in every browser and phone that had them open, not only the one you changed it from." },
      { es: "Los intentos fallidos de otra persona de conectarse como Companion ya no dejan a tu Companion sin poder reconectarse por unos minutos.", en: "Someone else's failed attempts to connect as a Companion no longer keep your Companion from reconnecting for a few minutes." }
    ]
  },
  {
    product: "stack",
    version: "0.2.72",
    date: "2026-12-13",
    items: [
      { es: "Un video que abrís desde el catálogo sigue con lo que estás viendo: en una carpeta, o con una búsqueda o un filtro, el siguiente (en orden o aleatorio) sale de ahí, entre los discos conectados.", en: "A video you open from the catalog keeps to what you are viewing: in a folder, or with a search or a filter, the next one (in order or at random) comes from there, among the connected drives." },
      { es: "En orden, al terminar un video sigue el próximo de la vista, aunque esté en otra página, y se detiene al llegar al final.", en: "In order, when a video ends the next one in the view plays, even if it is on another page, and playback stops at the end." },
      { es: "En tablet, la hoja de «Modo visualización» ya se muestra por encima de las miniaturas.", en: "On tablets, the «Modo visualización» (display mode) sheet now shows above the thumbnails." }
    ]
  },
  {
    product: "stack",
    version: "0.2.71",
    date: "2026-12-12",
    items: [
      { es: "Versión de seguridad: corrige dos fallos publicados el 9 de diciembre en la librería del canal remoto (ws) con los que alguien podía agotar la memoria del servidor o hacerlo caer.", en: "Security release: fixes two flaws published on 9 December in the remote channel's library (ws) that let someone exhaust the server's memory or bring it down." }
    ]
  },
  {
    product: "companion",
    version: "0.2.30",
    date: "2026-12-12",
    items: [
      { es: "Versión de seguridad: el Companion corre sobre Node.js 24.24.0, con los arreglos de diciembre en las conexiones cifradas, y la bandeja sobre Electron 43.9.2.", en: "Security release: the Companion runs on Node.js 24.24.0, with December's fixes to encrypted connections, and the tray on Electron 43.9.2." },
      { es: "FFmpeg 8.1.4: lee con más cuidado archivos FLAC, JPEG 2000, NSV, Bink y DASH dañados o raros.", en: "FFmpeg 8.1.4: reads damaged or unusual FLAC, JPEG 2000, NSV, Bink and DASH files more carefully." }
    ]
  },
  {
    product: "stack",
    version: "0.2.70",
    date: "2026-12-12",
    items: [
      { es: "Versión de seguridad: Node.js 24.24.0 en el servidor, con los arreglos de noviembre y diciembre (entre ellos, las conexiones cifradas a buckets S3), más las actualizaciones del sistema de las imágenes y de Fastify.", en: "Security release: Node.js 24.24.0 in the server, with November's and December's fixes (among them, encrypted connections to S3 buckets), plus the images' system updates and Fastify's." }
    ]
  },
  {
    product: "stack",
    version: "0.2.69",
    date: "2026-12-06",
    items: [
      { es: "**Administración › Discos** marca cada disco con un chip: «Al día» en verde si se conectó o escaneó hace poco, y «Reconectar» en rojo cuando lleva demasiado sin conectarse. Los días de cada uno se eligen ahí mismo (30 y 60 por defecto).", en: "**Administration › Drives** marks each drive with a chip: «Up to date» in green when it was connected or scanned recently, and «Reconnect» in red when it has been away too long. The days for each are chosen right there (30 and 60 by default)." },
      { es: "Cuando un video no se puede reproducir, el aviso dice por qué: ningún Companion tiene el disco conectado, su canal remoto no está abierto o no ofrece reproducción remota.", en: "When a video cannot be played, the notice says why: no Companion has the drive connected, its remote channel is not open, or it does not offer remote playback." }
    ]
  },
  {
    product: "companion",
    version: "0.2.29",
    date: "2026-12-06",
    items: [
      { es: "El canal remoto se abre apenas arranca el Companion: la reproducción remota ya no espera a que termine la primera revisión de los discos conectados, que con muchas capturas por rehacer podía durar horas.", en: "The remote channel opens as soon as the Companion starts: remote playback no longer waits for the first review of the connected drives, which could last hours with many frames to make again." },
      { es: "Los borrados, descargas y traslados pendientes tampoco esperan a esa primera revisión.", en: "Pending deletions, downloads and transfers no longer wait for that first review either." },
      { es: "Un clip corto ya no se avisa como «video cortado»: solo cuando faltan al menos 10 segundos de imagen.", en: "A short clip is no longer reported as a «cut video»: only when at least 10 seconds of picture are missing." }
    ]
  },
  {
    product: "companion",
    version: "0.2.28",
    date: "2026-12-06",
    items: [
      { es: "Trae su propio FFmpeg: ya no hace falta instalarlo aparte para leer los videos y hacer las capturas.", en: "Comes with its own FFmpeg: there is no need to install it separately to read videos and make frames." },
      { es: "Mientras copias archivos a un disco, los que todavía se están copiando esperan a la próxima revisión, y las capturas se dejan para cuando el disco deje de recibir datos.", en: "While files are being copied to a drive, the ones still being copied wait for the next check, and frames wait until the drive stops receiving data." },
      { es: "Si una captura no se puede leer, busca la imagen un poco más adelante (2, 10 y 30 s) y después un poco antes, sin repetir la captura anterior.", en: "If a frame cannot be read, it looks for the picture a little further on (2, 10 and 30 s) and then a little before, without repeating the previous frame." },
      { es: "Un video que se corta antes de lo que dice su cabecera se avisa como tal («no tiene imagen después de 1:25»), con las capturas que sí tiene.", en: "A video that stops before its header says is reported as such («has no picture after 1:25»), with the frames it does have." },
      { es: "Si falta FFmpeg, un solo aviso y los videos quedan para la próxima revisión, en vez de un error por video.", en: "If FFmpeg is missing, one notice, and the videos wait for the next check instead of one error per video." }
    ]
  },
  {
    product: "stack",
    version: "0.2.68",
    date: "2026-12-06",
    items: [
      { es: "Al abrir VideoCAT, el gato del logo cierra los ojos despacio mientras se comprueba la sesión; en la app de Android es el mismo de la pantalla de inicio, sin saltos.", en: "When VideoCAT opens, the logo's cat slowly closes its eyes while the session is checked; in the Android app it is the same one as the starting screen, without a jump." },
      { es: "Lo que todavía está cargando se ve como formas grises con la forma de lo que viene (tarjetas, grupos de Duplicados, filas, el mapa de carpetas), también en el navegador, en vez de «Cargando…».", en: "What is still loading shows as grey shapes of what is coming (cards, Duplicates groups, rows, the folder map), in the browser too, instead of «Loading…»." },
      { es: "**Disco en riesgo** pasa a ser un escudo discreto junto al lápiz de renombrar, en Administración; al pasar el cursor explica qué hace.", en: "**Drive at risk** becomes a quiet shield beside the rename pencil, in Administration; hovering over it explains what it does." },
      { es: "Un video cortado (más corto de lo que dice su cabecera) queda marcado como incompleto y ya no se reintentan sus capturas en cada revisión, hasta que el archivo cambie.", en: "A video cut short (shorter than its header says) is marked as incomplete and its frames are no longer retried on every check, until the file changes." }
    ]
  },
  {
    product: "companion",
    version: "0.2.28-beta.1",
    date: "2026-12-06",
    prerelease: true,
    items: [
      { es: "Trae su propio FFmpeg: ya no hace falta instalarlo aparte para leer los videos y hacer las capturas.", en: "Comes with its own FFmpeg: there is no need to install it separately to read videos and make frames." },
      { es: "Mientras copias archivos a un disco, los que todavía se están copiando esperan a la próxima revisión, y las capturas se dejan para cuando el disco deje de recibir datos.", en: "While files are being copied to a drive, the ones still being copied wait for the next check, and frames wait until the drive stops receiving data." },
      { es: "Si falta FFmpeg, un solo aviso y los videos quedan para la próxima revisión, en vez de un error por video.", en: "If FFmpeg is missing, one notice, and the videos wait for the next check instead of one error per video." }
    ]
  },
  {
    product: "stack",
    version: "0.2.67",
    date: "2026-12-06",
    items: [
      { es: "**Duplicados** muestra el nombre y la carpeta completos de cada copia, y marca la parte que cambia entre dos nombres parecidos («(copia)», la extensión, una fecha).", en: "**Duplicates** shows each copy's whole name and folder, and marks what changes between two names that look alike («(copia)», the extension, a date)." },
      { es: "**Disco en riesgo** (Administración): sus copias se proponen para borrar y se conserva la de cualquier otro disco, también en el modo asistido y en «Conecta primero».", en: "**Drive at risk** (Administration): its copies are proposed for deletion and the one on any other drive is kept, in the assisted mode and in «Connect first» too." }
    ]
  },
  {
    product: "stack",
    version: "0.2.66",
    date: "2026-12-05",
    items: [
      { es: "Los controles del reproductor de la web aparecen con solo pasar el mouse por encima, y se esconden (con el puntero) cuando se queda quieto o sale del video.", en: "The web player's controls show as soon as the mouse moves over it, and hide (with the pointer) when it rests or leaves the video." }
    ]
  },
  {
    product: "stack",
    version: "0.2.65",
    date: "2026-12-05",
    items: [
      { es: "**El reproductor de la web se ve como el de la app**: título y aleatorio arriba; abajo la barra de tiempo con silenciar, anterior, reproducir, siguiente, ajuste (ajustar, llenar o estirar), imagen en imagen y pantalla completa.", en: "**The web player looks like the app's**: title and shuffle on top; at the bottom the time bar with mute, previous, play, next, fit (fit, fill or stretch), picture in picture and full screen." },
      { es: "Al darle play el video ya no cambia de tamaño: ocupa el lugar de la miniatura, que queda de fondo con un círculo de carga hasta que arranca. **Anterior** vuelve al inicio, o en los primeros 3 segundos al video que viste antes.", en: "Pressing play no longer resizes the video: it takes the picture's place, which stays behind a loading circle until it starts. **Previous** goes back to the start, or within the first 3 seconds to the video you watched before." }
    ]
  },
  {
    product: "android",
    version: "1.3.0",
    date: "2026-12-05",
    items: [
      { es: "**Reproductor nuevo**: arriba el título con pista de audio, subtítulos y aleatorio; abajo la barra de tiempo con candado, anterior, reproducir, siguiente, ajuste (ajustar, llenar o estirar) e imagen en imagen.", en: "**New player**: the title on top with audio track, subtitles and shuffle; at the bottom the time bar with lock, previous, play, next, fit (fit, fill or stretch) and picture in picture." },
      { es: "**Gestos en toda la pantalla**: de lado adelanta o atrasa; arriba o abajo en la mitad derecha cambia el volumen, y en la izquierda el brillo (vuelve al cerrar el reproductor). Los bordes de arriba y abajo quedan para el sistema.", en: "**Gestures anywhere on the picture**: sideways seeks; up or down on the right half sets the volume, and on the left half the brightness (back to normal when the player closes). The top and bottom edges stay with the system." },
      { es: "**Anterior** vuelve al inicio del video, o en sus primeros 3 segundos al video que viste antes (con el servidor 0.2.64).", en: "**Previous** goes back to the start of the video, or within its first 3 seconds to the video you watched before (with server 0.2.64)." }
    ]
  },
  {
    product: "stack",
    version: "0.2.64",
    date: "2026-12-05",
    items: [
      { es: "**Capturas** dice cuándo se rehacen las de cada disco (al conectarlo, al reiniciar el Companion o cada 15 minutos; un bucket, en su próximo escaneo) y el avance se actualiza solo.", en: "**Captures** says when each disk's frames are made again (when it connects, when the Companion restarts or every 15 minutes; a bucket, on its next scan) and the progress updates by itself." },
      { es: "En la app de Android 1.3.0, **Anterior** vuelve al video que viste antes.", en: "In Android app 1.3.0, **Previous** goes back to the video you watched before." }
    ]
  },
  {
    product: "companion",
    version: "0.2.27",
    date: "2026-12-05",
    items: [
      { es: "Hace las capturas al tamaño que pide el servidor (Administración → Capturas) y rehace las de otro tamaño al conectar el disco.", en: "Makes frames at the size the server asks for (Administration → Captures), and makes again the ones of another size when the disk connects." },
      { es: "Solo se abren, borran o descargan archivos de video, nunca un programa que haya en el disco.", en: "Only video files are opened, deleted or downloaded, never a program found on the drive." },
      { es: "El registro de actividad sigue el idioma del Companion.", en: "The activity log follows the Companion's language." }
    ]
  },
  {
    product: "stack",
    version: "0.2.63",
    date: "2026-12-05",
    items: [
      { es: "**Tamaño de las capturas** (Administración → Capturas): 480, 640 (el de siempre), 960, 1280 (720p), 1920 (1080p) o 3840 px (2160p · 4K), en general o por disco. Antes de guardar dice cuánto ocuparían frente al espacio libre del servidor y avisa si no alcanza.", en: "**Frame size** (Administration → Captures): 480, 640 (the usual one), 960, 1280 (720p), 1920 (1080p) or 3840 px (2160p · 4K), in general or per disk. Before saving it tells how much they would take against the server's free space, and warns when it would not fit." },
      { es: "Las capturas se rehacen al conectar cada disco (un bucket, en su siguiente escaneo); las de antes quedan hasta tener su reemplazo, y un video más angosto nunca se agranda. Hace falta el Companion 0.2.27.", en: "Frames are made again when each disk connects (a bucket, on its next scan); the old ones stay until replaced, and a narrower video is never enlarged. Needs Companion 0.2.27." }
    ]
  },
  {
    product: "companion",
    version: "0.2.27-beta.1",
    date: "2026-12-05",
    prerelease: true,
    items: [
      { es: "Hace las capturas al tamaño que pide el servidor y rehace las de otro tamaño al conectar el disco.", en: "Makes frames at the size the server asks for, and makes again the ones of another size when the disk connects." }
    ]
  },
  {
    product: "stack",
    version: "0.2.62",
    date: "2026-12-05",
    items: [
      { es: "**Zoom en el visor de capturas** (detalle y Review): la rueda acerca y aleja donde está el puntero, con zoom se arrastra la imagen, el doble clic alterna 2,5×, y las teclas `+`, `-` y `0` también sirven. En el teléfono, pellizcar con dos dedos.", en: "**Zoom in the frame viewer** (detail and Review): the wheel zooms in and out where the pointer is, a zoomed image can be dragged, a double click toggles 2.5×, and the `+`, `-` and `0` keys work too. On a phone, pinch with two fingers." }
    ]
  },
  {
    product: "stack",
    version: "0.2.61",
    date: "2026-11-30",
    items: [
      { es: "Al pasar de página con **Anterior** o **Siguiente**, la lista sube sola hasta el primer video de la página nueva.", en: "Moving with **Previous** or **Next** takes the list up to the first video of the new page." }
    ]
  },
  {
    product: "stack",
    version: "0.2.60",
    date: "2026-11-29",
    items: [
      { es: "**Videos privados** en el menú «Más»: todas las carpetas protegidas en un solo lugar, con búsqueda. Se abre con la huella en la app de Android 1.2.0, o con el PIN.", en: "**Private videos** in the More menu: every protected folder in one place, with a search. It opens with the fingerprint in Android app 1.2.0, or with the PIN." },
      { es: "**Reproducción aleatoria** en el menú «Más»: arma una lista al azar con los videos de los discos disponibles, sin repetir, que empieza con 10 y crece hasta 500 mientras ves el primero.", en: "**Random playback** in the More menu: a random list of the videos on the available drives, without repeats, that starts with 10 and grows to 500 while the first one plays." },
      { es: "Dentro de la app de Android 1.2.0, una carpeta protegida pide la huella antes que el PIN. La primera vez en cada teléfono hace falta el PIN una vez.", en: "Inside Android app 1.2.0, a protected folder asks for the fingerprint before the PIN. The first time on each phone, the PIN is needed once." }
    ]
  },
  {
    product: "android",
    version: "1.2.0",
    date: "2026-11-29",
    items: [
      { es: "Las carpetas protegidas se abren con la huella: el PIN solo aparece si la huella no puede, y la primera vez en el teléfono. Necesita el servidor 0.2.60.", en: "Protected folders open with the fingerprint: the PIN only shows when the fingerprint cannot, and the first time on the phone. Needs server 0.2.60." }
    ]
  },
  {
    product: "android",
    version: "1.1.1",
    date: "2026-11-29",
    items: [
      { es: "Mientras un video carga, en el reproductor solo se ve el círculo de carga: los botones del centro aparecen cuando el video arranca.", en: "While a video loads, the player shows only the loading circle: the buttons in the middle appear once the video starts." }
    ]
  },
  {
    product: "stack",
    version: "0.2.59",
    date: "2026-11-29",
    items: [
      { es: "**Novedades**: lo nuevo de cada versión del servidor, la app de Android y el Companion, en el menú y en GitHub. Después de cada actualización aparece un aviso para verlo.", en: "**What's new**: what each release of the server, the Android app and the Companion brings, in the menu and on GitHub. A notice offers it after every update." }
    ]
  },
  {
    product: "stack",
    version: "0.2.58",
    date: "2026-11-29",
    items: [
      { es: "**Entrar con la huella, sin contraseña**, desde la app de Android 1.1.0: durante 60 días, y con las carpetas protegidas después de escribir su PIN una vez en ese teléfono. **Perfil › Acceso con huella** muestra esos teléfonos y cierra el acceso de cualquiera.", en: "**Sign in with the fingerprint, without the password**, from Android app 1.1.0: for 60 days, and with the protected folders once their PIN is typed on that phone. **Profile › Fingerprint sign-in** lists those phones and signs any of them out." },
      { es: "Vista **Carpetas** en el catálogo, junto a cuadrícula y lista: todas las carpetas por nombre, con búsqueda instantánea, cuántos videos tiene cada una y en qué discos está. Al abrir una, cada video muestra su disco.", en: "**Folders** view in the catalog, beside grid and list: every folder by name, with an instant search, how many videos each holds and which drives it is on. Inside one, every video shows its drive." },
      { es: "**Modo visualización** en el menú «Más» de la app de Android 1.1.0: la pantalla con el brillo que elijas mientras VideoCAT está abierta.", en: "**Viewing mode** in the More menu of Android app 1.1.0: the screen at the brightness you choose while VideoCAT is open." }
    ]
  },
  {
    product: "android",
    version: "1.1.0",
    date: "2026-11-29",
    items: [
      { es: "Con el bloqueo con huella activado, la huella también reemplaza a la contraseña de VideoCAT durante 60 días, y abre las carpetas protegidas después de escribir su PIN una vez en el teléfono. Un solo aviso desbloquea la app e inicia la sesión. Necesita el servidor 0.2.58.", en: "With the fingerprint lock on, the fingerprint also replaces VideoCAT's password for 60 days, and opens the protected folders once their PIN is typed on the phone. One prompt unlocks the app and signs in. Needs server 0.2.58." },
      { es: "**Modo visualización**: fija el brillo de la pantalla mientras usas VideoCAT, por ejemplo alto para ver videos, y lo recuerda. Al salir de la app, el teléfono vuelve a su brillo.", en: "**Viewing mode**: keeps the screen at a brightness of your choosing while you use VideoCAT, high for watching videos, say, and remembers it. Leaving the app gives the phone its brightness back." }
    ]
  },
  {
    product: "stack",
    version: "0.2.57",
    date: "2026-11-28",
    items: [
      { es: "Los números del catálogo y de Review se ven completos en el teléfono, en dos filas de dos, sin deslizar de lado.", en: "The catalog and Review numbers fit the phone, in two rows of two, without sliding sideways." }
    ]
  },
  {
    product: "android",
    version: "1.0.0",
    date: "2026-11-28",
    items: [
      { es: "Primera versión estable para todos, como APK en GitHub Releases. Es la 0.5.0 sin la marca de prueba.", en: "First stable release for everyone, as an APK in GitHub Releases. It is 0.5.0 without the test mark." }
    ]
  },
  {
    product: "stack",
    version: "0.2.56",
    date: "2026-11-28",
    items: [
      { es: "En el teléfono, los discos son una sola línea: cuántos hay elegidos, sus iniciales y sus nombres. **Elegir** abre la lista completa desde abajo, sin deslizar de lado.", en: "On phones, the drives are a single line: how many are chosen, their initials and names. **Choose** opens the full list from the bottom, with no sideways scrolling." },
      { es: "Dentro de la app de Android, mientras cargan los datos se ven formas grises en su lugar, en vez de «Cargando...» y ceros.", en: "Inside the Android app, grey shapes stand where the data is coming instead of «Loading...» and zeros." }
    ]
  },
  {
    product: "android",
    version: "0.5.0",
    date: "2026-11-28",
    prerelease: true,
    items: [
      { es: "**Se actualiza desde GitHub**: avisa cuando sale una versión nueva y la instala al confirmar, sin obligar. Cada descarga se comprueba antes de abrir el instalador.", en: "**Updates from GitHub**: it says when a new version is out and installs it when you confirm, never forced. Every download is checked before the installer opens." },
      { es: "Al deslizar para avanzar, una barra fina abajo en lugar del recuadro en el centro del video.", en: "Swiping to seek shows a thin bar at the bottom instead of a box in the middle of the video." }
    ]
  },
  {
    product: "stack",
    version: "0.2.55",
    date: "2026-11-28",
    items: [
      { es: "Los botones crecen con su texto cuando el teléfono usa letra grande.", en: "Buttons grow with their label when the phone uses a large font." },
      { es: "**Ajustes de la app** también en el menú «Más» y en la barra lateral de la app de Android.", en: "**App settings** also in the More menu and the sidebar of the Android app." }
    ]
  },
  {
    product: "android",
    version: "0.4.0",
    date: "2026-11-28",
    prerelease: true,
    items: [
      { es: "La huella funciona como la contraseña de la app: la vuelve a pedir al cerrarla, al bloquear el teléfono y después de 0, 1, 5 o 15 minutos fuera. Los ajustes se abren desde la propia app.", en: "The fingerprint works as the app's password: it asks again after closing it, locking the phone, and 0, 1, 5 or 15 minutes away. Settings open from inside the app." },
      { es: "**Deslizar para avanzar** en el reproductor, como en MX Player, y un gato que cierra los ojos mientras carga.", en: "**Swipe to seek** in the player, as in MX Player, and a cat that closes its eyes while loading." }
    ]
  },
  {
    product: "android",
    version: "0.3.0",
    date: "2026-11-27",
    prerelease: true,
    items: [
      { es: "**Bloqueo con huella** (o rostro, o el PIN del teléfono) para abrir VideoCAT.", en: "**Fingerprint lock** (or face, or the phone's PIN) to open VideoCAT." },
      { es: "Audio AC3, E-AC3, DTS y TrueHD en el reproductor, aunque el teléfono no lo traiga.", en: "AC3, E-AC3, DTS and TrueHD audio in the player, even when the phone lacks it." }
    ]
  },
  {
    product: "stack",
    version: "0.2.54",
    date: "2026-11-27",
    items: [
      { es: "Dentro de la app de Android, **Reproducir remotamente** usa el reproductor del teléfono: MKV y HEVC, con la pantalla apagada e imagen en imagen.", en: "Inside the Android app, **Play remotely** uses the phone's player: MKV and HEVC, with the screen off and in picture in picture." },
      { es: "El botón atrás de Android cierra el detalle, un diálogo o un menú antes de salir de la sección.", en: "Android's Back button closes the detail, a dialog or a menu before leaving the section." }
    ]
  },
  {
    product: "android",
    version: "0.2.0",
    date: "2026-11-27",
    prerelease: true,
    items: [
      { es: "**Reproductor nativo**: MKV, MP4, WebM y más, siguiente y aleatorio, imagen en imagen y reproducción con la pantalla apagada.", en: "**Native player**: MKV, MP4, WebM and more, next and shuffle, picture in picture and playback with the screen off." }
    ]
  },
  {
    product: "stack",
    version: "0.2.53",
    date: "2026-11-27",
    items: [
      { es: "VideoCAT funciona completo por `http://` con una dirección de la red de casa: los cambios y **Copiar** ya no fallan en silencio.", en: "VideoCAT works fully over `http://` at a home network address: changes and **Copy** no longer fail silently." },
      { es: "Lista para la app de Android.", en: "Ready for the Android app." }
    ]
  },
  {
    product: "android",
    version: "0.1.0",
    date: "2026-11-27",
    prerelease: true,
    items: [
      { es: "Primera versión: abre tu propio servidor de VideoCAT en una app, con atrás, descargas y el color del tema en las barras del sistema.", en: "First release: your own VideoCAT server in an app, with Back, downloads and the theme's color on the system bars." }
    ]
  },
  {
    product: "stack",
    version: "0.2.52",
    date: "2026-11-27",
    items: [
      { es: "Versión de seguridad tras una revisión completa. Hay que volver a iniciar sesión: las sesiones quedan atadas a la contraseña de administrador.", en: "Security release after a full review. Sign in again: sessions are now tied to the admin password." },
      { es: "**Salir** cierra la sesión del todo, no solo en ese navegador, y los límites de intentos de inicio de sesión y de PIN ya no se pueden burlar.", en: "**Sign out** closes the session for good, not only in that browser, and sign-in and PIN attempt limits can no longer be bypassed." }
    ]
  },
  {
    product: "companion",
    version: "0.2.26-beta.1",
    date: "2026-11-27",
    prerelease: true,
    items: [
      { es: "Solo se abren, borran o descargan archivos de video, nunca un programa que haya en el disco.", en: "Only video files are opened, deleted or downloaded, never a program found on the drive." }
    ]
  },
  {
    product: "stack",
    version: "0.2.51",
    date: "2026-11-22",
    items: [
      { es: "Los videos se pueden abrir **a pantalla completa**, con sus capturas grandes y todos los datos a la vez (**Abrir en**, o `F`). Cada navegador recuerda su elección.", en: "Videos can open **full screen**, with their captures large and every detail at once (**Open in**, or `F`). Each browser remembers its choice." }
    ]
  },
  {
    product: "companion",
    version: "0.2.25-beta.1",
    date: "2026-10-29",
    prerelease: true,
    items: [
      { es: "El registro de actividad del Companion también sigue su idioma.", en: "The Companion's activity log follows its language too." }
    ]
  },
  {
    product: "companion",
    version: "0.2.24",
    date: "2026-10-28",
    items: [
      { es: "La bandeja y sus ventanas también llevan las correcciones de seguridad de Node.js de octubre de 2026.", en: "The tray and its windows carry the October 2026 Node.js security fixes too." }
    ]
  },
  {
    product: "companion",
    version: "0.2.23",
    date: "2026-10-24",
    items: [
      { es: "**Salud de los discos (SMART)** y el Companion en inglés, según el idioma de Windows o el que elijas.", en: "**Drive health (SMART)**, and the Companion in English, following Windows' language or the one you choose." }
    ]
  },
  {
    product: "stack",
    version: "0.2.50",
    date: "2026-10-23",
    items: [
      { es: "Corrección de seguridad en el servidor (zod 4.6.7).", en: "Security fix in the server (zod 4.6.7)." }
    ]
  },
  {
    product: "stack",
    version: "0.2.49",
    date: "2026-10-23",
    items: [
      { es: "**Salud de los discos**: Administración muestra el estado SMART de cada disco y avisa en todas las secciones cuando uno puede fallar (Companion 0.2.23).", en: "**Drive health**: Administration shows each drive's SMART status and warns on every section when one may fail (Companion 0.2.23)." }
    ]
  },
  {
    product: "stack",
    version: "0.2.48",
    date: "2026-10-23",
    items: [
      { es: "**Archivos con problema de lectura** (sectores dañados): filtro en el catálogo, aviso por disco y **Volver a leerlos** (Companion 0.2.22).", en: "**Files with a read problem** (bad sectors): a catalog filter, a notice per drive and **Read them again** (Companion 0.2.22)." }
    ]
  },
  {
    product: "companion",
    version: "0.2.22",
    date: "2026-10-23",
    items: [
      { es: "Lecturas con tiempo límite: un disco que deja de responder ya no traba escaneos, traslados ni borrados.", en: "Reads with a time limit: a drive that stops answering no longer stalls scans, transfers or deletions." }
    ]
  },
  {
    product: "stack",
    version: "0.2.47",
    date: "2026-10-22",
    items: [
      { es: "**Buckets S3** como si fueran discos: se catalogan, se reproducen y se descargan (Administración › Almacenamiento S3).", en: "**S3 buckets** as if they were drives: catalogued, played and downloaded (Administration › S3 storage)." }
    ]
  },
  {
    product: "stack",
    version: "0.2.46",
    date: "2026-10-22",
    items: [
      { es: "Duplicados avisa cuando la selección de discos oculta grupos, con **Ver todos**.", en: "Duplicates says when the drive selection hides groups, with **See all**." }
    ]
  },
  {
    product: "stack",
    version: "0.2.45",
    date: "2026-10-22",
    items: [
      { es: "Las carpetas renombradas no se vuelven a escanear, y una copia en el mismo disco ya no le quita la ficha al original (Companion 0.2.21).", en: "Renamed folders are not scanned again, and a copy on the same drive no longer takes the original's entry (Companion 0.2.21)." },
      { es: "Los discos se reconocen por su marcador, nunca por la letra, y el nombre que eliges en la web llega al disco.", en: "Drives are recognized by their marker, never by their letter, and the name you choose in the web reaches the drive." }
    ]
  },
  {
    product: "companion",
    version: "0.2.21",
    date: "2026-10-22",
    items: [
      { es: "El agente corre con su propio Node.js con las correcciones de seguridad, y descarga videos de buckets S3.", en: "The agent runs on its own patched Node.js, and downloads videos from S3 buckets." }
    ]
  },
  {
    product: "stack",
    version: "0.2.44",
    date: "2026-10-21",
    items: [
      { es: "Versión de seguridad: Node.js 24.22.1 en el servidor y el Companion.", en: "Security release: Node.js 24.22.1 in the server and the Companion." }
    ]
  },
  {
    product: "stack",
    version: "0.2.43",
    date: "2026-10-20",
    items: [
      { es: "Junto al número de videos, el tamaño total de todas las coincidencias de la búsqueda y los filtros.", en: "Beside the number of videos, the total size of every match of the search and filters." }
    ]
  },
  {
    product: "stack",
    version: "0.2.42",
    date: "2026-10-18",
    items: [
      { es: "Un archivo que deja de responder ya no traba el escaneo: queda **En riesgo** y se sigue con el resto (Companion 0.2.16). El ícono de la bandeja dice qué está haciendo.", en: "A file that stops answering no longer stalls the scan: it is marked **At risk** and the rest goes on (Companion 0.2.16). The tray icon's tooltip says what it is doing." }
    ]
  },
  {
    product: "stack",
    version: "0.2.41",
    date: "2026-10-18",
    items: [
      { es: "El ícono del Companion se anima con el color de acento mientras trabaja (Companion 0.2.15).", en: "The Companion's icon animates in the accent color while it works (Companion 0.2.15)." }
    ]
  },
  {
    product: "stack",
    version: "0.2.40",
    date: "2026-10-17",
    items: [
      { es: "El control de traslados del encabezado pasa a ser un ícono.", en: "The header's transfers control becomes an icon." }
    ]
  }
];
