# App de VideoCAT para Android

Plan para tener VideoCAT en Android como app propia, publicable en Google Play y también como APK firmado en las releases de GitHub. Acordado el 2026-11-27.

## La idea

- **La app abre la web del propio servidor** de cada persona en un WebView, en vez de traer la interfaz empaquetada. Como cada instalación tiene su servidor y su versión, la app y la web nunca quedan desfasadas, y cada versión nueva del stack llega al teléfono sin publicar nada en Play. La sesión es la de siempre: la cookie `SameSite=lax` del mismo origen.
- **Lo nativo es solo lo que un WebView no puede hacer:**
  - el reproductor (Media3/ExoPlayer): MKV y, según el teléfono, HEVC, pantalla completa de verdad, imagen en imagen y reproducción en segundo plano;
  - Chromecast con el SDK de Cast para Android, porque el de la web depende de Chrome y no funciona en un WebView;
  - la pantalla para conectar con el servidor.
- **Kotlin**, sin frameworks híbridos: la app es chica y lo único que se escribe es lo nativo.

Se descartaron:
- **Nativo puro:** habría que reescribir y mantener dos interfaces.
- **Capacitor:** empaqueta la interfaz, con el desfase de versiones y obliga a cambiar CORS y cookies.
- **Tauri 2 para Android:** igual terminaría con los plugins en Kotlin.
- **TWA:** exige un dominio fijo y verificado, y cada persona tiene el suyo.

## El puente entre la web y la app

La app inyecta `window.VideoCatAndroid` antes de que corra la página (`@JavascriptInterface`, que solo pasa números y textos):

| Método | Devuelve | Desde |
| --- | --- | --- |
| `version()` | Versión del puente (entero ≥ 1) | Versión 1 |
| `capabilities()` | Lista JSON de lo que la app hace nativo: `"play"` desde la app 0.2.0, `"settings"` desde la 0.3.0, `"device-login"` y `"display-mode"` desde la 1.1.0, `"protected-unlock"` desde la 1.2.0; `"cast"` más adelante. | Versión 1 |
| `themeColor(css)` | Uso interno: un script de la propia app le pasa el `theme-color` de la página para teñir las barras del sistema. | Versión 1 |
| `play(json)` | Reproduce en el reproductor nativo una sesión de streaming que abrió la página: `{url, title, subtitle, position, shuffle, canNext, canRandom, canPrevious}` (posición en segundos; `canPrevious` desde el stack 0.2.64: hay un video reproducido antes en esta sesión del reproductor). Solo acepta `/api/streams/<id>/content` del servidor de la app, sin parámetros. | Versión 2 |
| `stop()` | Cierra el reproductor nativo cuando la página detiene el video. | Versión 2 |
| `openSettings()` | Abre los ajustes de la app (bloqueo con huella, servidor). La web lo ofrece en el menú «Más», en la barra lateral y en Perfil cuando la app anuncia `"settings"`. | Versión 3 |
| `signedIn()` | La página tiene sesión. Con el bloqueo activado, la app ofrece entrar con la huella desde entonces (ver «Entrar con la huella, sin contraseña»). | Versión 4 |
| `signedOut()` | Se pulsó Salir: la app olvida su acceso con huella (el servidor ya lo cerró). | Versión 4 |
| `displayMode()` | El «Modo visualización» como JSON: `{"enabled":true,"level":0.8}` (nivel de 0,05 a 1). | Versión 5 |
| `setDisplayMode(enabled, level)` | Lo activa o apaga con ese nivel y lo guarda en el teléfono. | Versión 5 |
| `unlockProtected()` | La página necesita las carpetas protegidas: la app pide la huella, con ella pide una sesión nueva y contesta con `window.videocatAndroidProtectedUnlock({"result": …})`: `"unlocked"`, `"needs-pin"` (a este teléfono nunca se le dieron: hay que escribir el PIN una vez), `"cancelled"` o `"unavailable"` (sin acceso con huella). Solo con los dos últimos casos, o con `"needs-pin"`, la página muestra el PIN. | Versión 6 |

Lo que la app hace de forma nativa lo anuncia en `capabilities()`, y la web solo le pasa lo que la app declara. Sin el puente, o con un puente roto, la página se comporta como en un navegador. La web lo lee en `apps/web/src/lib/android-app.ts`, y la app lo define en `apps/android/app/src/main/kotlin/app/videocat/android/WebBridge.kt`.

En sentido contrario, la página expone una función a la app:

| Función de la página | La app la llama | Devuelve |
| --- | --- | --- |
| `window.videocatAndroidBack()` | Con el botón atrás de Android | `true` si cerró lo que estaba abierto encima (el detalle de un video, un diálogo, un menú); `false` si no había nada. Con `false`, o con un servidor anterior al 0.2.54 que no la tiene, la app vuelve a la sección anterior o sale. |
| `window.videocatAndroidSessionRefreshed()` | Cuando la huella abrió una sesión nueva con la página ya abierta | Nada: la página vuelve a comprobar su sesión y las carpetas protegidas (stack 0.2.58). |

El reproductor nativo le avisa a la página con `window.videocatAndroidPlayer(evento)` y espera su respuesta (`play()` con la sesión siguiente, o `stop()`):

| Evento | Cuándo | Qué hace la página |
| --- | --- | --- |
| `{"type":"next"}` | Se pulsó siguiente | Abre el siguiente video, o uno al azar con aleatorio activado, y le pasa la sesión nueva |
| `{"type":"previous"}` | Se pulsó anterior en los primeros 3 segundos y la página dijo `canPrevious` (app 1.3.0). Pasados los 3 segundos, o sin `canPrevious`, anterior vuelve al inicio sin avisar | Abre el video reproducido antes en esta sesión del reproductor (la página guarda la lista; se vacía al cerrar el reproductor) y le pasa la sesión nueva |
| `{"type":"ended"}` | El video terminó | Con aleatorio, otro al azar; si no, detiene |
| `{"type":"shuffle","enabled":true}` | Se cambió aleatorio en el reproductor | Guarda la preferencia, la misma que usa la web |
| `{"type":"closed","position":12.3}` | Se cerró el reproductor (X, atrás, al cerrar la ventana de imagen en imagen) | Cierra la sesión de streaming |
| `{"type":"error","position":12.3,"format":true}` | Falló la reproducción; `format`: el teléfono no pudo leer o decodificar el archivo | Pide el MP4 temporal si sirve; si no, reintenta una vez desde esa posición; si vuelve a fallar, detiene y lo explica |

Cada video avisa una sola vez que terminó o falló, para que la página nunca salte un video de más.

Cualquier página que muestre el WebView puede llamar al puente, también un inicio de sesión de otro sitio delante del servidor. Por eso ningún método puede leer datos ni actuar en nombre de la persona sin comprobar desde qué página lo llaman.

Los métodos de las fases siguientes (por ejemplo `play(json)` con la URL de la sesión de streaming, el título y la posición) se suman al puente subiendo su versión, y se documentan aquí.

## Fases

1. **Servidor y web.** Hecho, en el stack 0.2.53.
   - La web funciona entera fuera de un contexto seguro (`http://` con una dirección que no sea localhost): `crypto.randomUUID` y `navigator.clipboard` solo existen en contexto seguro y no tenían respaldo. Las acciones fallaban en silencio y «Copiar» no copiaba.
   - La web reconoce el puente. Dentro de la app cuenta como instalada (no ofrece instalarse) y oculta Chromecast hasta que la app anuncie `"cast"`.
2. **App base.** Hecha en `apps/android` (app 0.1.0; la parte web va en el stack 0.2.54).
   - **Pantalla de conexión.**
     - Sin `https://` ni `http://`, prueba primero https y después http.
     - Guarda el servidor solo si `/api/health` responde como VideoCAT. Sigue la redirección de http a https y acepta una redirección a otro sitio, que es un inicio de sesión delante del servidor (Cloudflare Access).
     - Avisa si la dirección va sin cifrar fuera de la red de casa.
     - Los errores distinguen: no responde, tarda demasiado, certificado no válido, no es VideoCAT.
   - **WebView.**
     - La sesión es la cookie de siempre (12 horas) y sobrevive a cerrar la app.
     - El botón atrás sale primero de la pantalla completa, luego cierra lo que haya abierto encima y luego vuelve a la sección anterior.
     - Los enlaces a otros sitios se abren en el navegador. Las descargas del propio servidor (el CSV de Auditoría) van al gestor de descargas de Android con la sesión.
     - Hay pantalla completa de video, y las barras del sistema toman el color del tema activo de la web.
     - Si el servidor no responde y no hay copia de la PWA, sale una pantalla con «Reintentar» y «Cambiar servidor». También se cambia de servidor manteniendo pulsado el ícono.
   - **Ícono adaptativo** con versión monocroma (íconos temáticos de Android 13 o superior) y splash con el gato.
   - **Seguridad.**
     - Sin copia de seguridad de los datos: la cookie no viaja a Google Drive.
     - El WebView no tiene acceso a los archivos del teléfono.
     - Nunca se acepta un certificado inválido. Sí se aceptan los de una autoridad que la persona haya instalado en el teléfono.
   - **Builds.**
     - CI compila, prueba y pasa lint en cada cambio.
     - `release-android.yml` firma el APK y el AAB. Se lanza a mano y, si se pide, publica la release `android-vX.Y.Z` sin marcarla como la última del repositorio.
3. **Reproductor nativo.** Hecho en la app 0.2.0; la parte web va en el stack 0.2.54.
   - **Media3 (ExoPlayer) 1.11.** Lee MKV, MP4, WebM, AVI y TS; el códec depende del teléfono (HEVC casi siempre). Las pistas de audio y subtítulos del archivo se eligen en el reproductor.
   - **Controles** (app 1.3.0, `layout/player_controls.xml`; maqueta aprobada: https://claude.ai/artifact/SvqEKP3zV1adZ1gRnKDNRx). Arriba: atrás, título y disco, pista de audio, subtítulos y aleatorio (naranja cuando está activo). Abajo: tiempo, barra y duración, y debajo candado · anterior · reproducir · siguiente · ajuste · imagen en imagen. Doble toque a cada lado: ±10 s. Al cerrar se vuelve al detalle.
     - **Anterior:** pasados 3 segundos vuelve al inicio; antes, al video reproducido antes en esta sesión (lo guarda la página), como en la mayoría de los reproductores.
     - **Ajuste:** ajustar (todo el video), llenar la pantalla (recorta los bordes) o estirar.
     - **Candado:** sin controles, toques ni gestos; un toque muestra el candado unos segundos para abrirlo.
   - **Gestos** (`PlayerGestures`), en toda la pantalla salvo una franja arriba (40 dp) y abajo (32 dp) que queda para los gestos del sistema. El gesto elige su dirección al empezar y no la cambia hasta soltar, así el volumen nunca mueve el video.
     - **De lado: avanzar o retroceder** (app 0.4.0; en toda la pantalla desde la 1.3.0, antes solo en la mitad inferior), como en MX Player. Todo el ancho equivale a 2 minutos (`SwipeSeek`). Mientras se arrastra no aparecen los controles: solo una barra fina abajo (el punto de partida en blanco translúcido, el de llegada en naranja) y encima, en letra chica con sombra, «12:34 / 45:00 · +0:15». El salto se hace al soltar.
     - **Arriba o abajo en la mitad derecha: volumen** del teléfono (multimedia), con un indicador propio en vez del panel del sistema. Recorrer el 70 % del alto va de 0 al máximo.
     - **Arriba o abajo en la mitad izquierda: brillo**, solo de la ventana de la app y mientras el reproductor está abierto. Al cerrarlo vuelve el de la app (el del «Modo visualización», o el del teléfono).
   - **Pantalla.** Gira sola a horizontal o vertical según el video, a pantalla completa sin barras.
   - **Imagen en imagen.** Entra sola al salir de la app con el video sonando, y también con su botón. Cerrar la ventana detiene el video, y si el video termina en ella, la ventana se va.
   - **Segundo plano.** Sigue con la pantalla apagada, con notificación y controles en la pantalla de bloqueo (`PlaybackService`, servicio en primer plano de tipo `mediaPlayback`).
   - **La sesión de siempre.** El reproductor pide el video con la cookie del WebView, y solo al servidor de la app.
   - **El MP4 temporal, solo si hace falta.** Dentro de la app no aparece su botón: el teléfono prueba el original y, si no puede con el formato, la página pide el MP4 temporal sola.
   - **Audio AC3, E-AC3, DTS y TrueHD** (app 0.3.0). Primero los decodificadores del teléfono; para lo que no trae entra FFmpeg, con el decodificador ya compilado que publica Jellyfin (`org.jellyfin.media3:media3-ffmpeg-decoder`, GPL v3, compatible con la AGPL; ver NOTICE). Está compilado contra Media3 1.9.0; antes de adoptarlo se comprobó que cada método y campo de Media3 que usa existe igual en la 1.11. El renderer se agrega por nombre en `PlayerHolder` (`WithFfmpegAudio`): por reflexión, como lo hace Media3, R8 lo borraba del build de release. Suma unos 5 MB al APK (ARM y x86_64).
4. **Chromecast nativo.**

**Bloqueo con huella** (app 0.3.0, fuera de las fases; ampliado en la 0.4.0):
- En **Ajustes de la app**: «Pedir mi huella para abrir VideoCAT». Acepta también el rostro, o el PIN, patrón o contraseña del teléfono.
- **Dónde se abren los ajustes:**
  - en la web, en el menú «Más» del teléfono y en la barra lateral, además de Perfil (stack 0.2.55);
  - manteniendo pulsado el ícono de la app.
- Activarlo o desactivarlo pide la huella primero. Si los ajustes se abren con la app bloqueada (desde el ícono, o después de bloquear el teléfono), también la piden antes de mostrarse.
- **Funciona como la contraseña de la app.** La vuelve a pedir:
  - al abrirla de nuevo después de cerrarla: con Atrás, deslizándola desde Recientes o forzando su detención;
  - al bloquear el teléfono (se apaga la pantalla), aunque se vuelva enseguida;
  - al volver de otra app pasado el tiempo elegido: enseguida, al minuto, a los 5 o a los 15 minutos.
- No la pide al girar el teléfono, al pasar entre pantallas de la app ni con el video en imagen en imagen.
- **Cómo se lleva la cuenta.** El estado desbloqueado vive solo en el proceso (`AppLock`), así que un proceso nuevo siempre arranca bloqueado. `VideoCatApp` cuenta las pantallas visibles para saber cuándo la app entera pasa a segundo plano, y escucha `ACTION_SCREEN_OFF` para el bloqueo del teléfono. `MainActivity` vuelve a bloquear cuando se crea sin estado guardado o se cierra del todo, y `PlaybackService` cuando la tarea se quita de Recientes.
- **Al volver de la pantalla de bloqueo del teléfono**, el sistema cancela el aviso de huella que la app había abierto detrás. Por eso la app lo vuelve a mostrar en cuanto queda al frente, salvo que la persona lo haya cerrado: entonces lo pide el botón Desbloquear.
- Con el bloqueo activado, la vista de apps recientes no muestra el catálogo (Android 13+).
- Si el teléfono se queda sin bloqueo de pantalla, la app lo desactiva y avisa.
- Es un bloqueo de privacidad: la sesión sigue en el teléfono como antes.

**Entrar con la huella, sin contraseña** (app 1.1.0, stack 0.2.58). Con el bloqueo activado, la huella también reemplaza a la contraseña de VideoCAT durante 60 días y abre las carpetas protegidas:
- **Primera vez.** Después de escribir la contraseña (o al activar el bloqueo con la sesión abierta), la app muestra «Entrar con tu huella · Para que VideoCAT no te pida la contraseña durante 60 días». Con la huella, pide al servidor un registro para este teléfono (`POST /api/auth/devices`) y guarda el token que recibe.
- **Cómo se guarda.** El token va cifrado (AES-GCM) con una llave del Keystore de Android que solo se abre con una huella fuerte o el PIN del teléfono, en cada uso (`DeviceLogin`). Agregar una huella nueva al teléfono destruye la llave, y entonces se vuelve a pedir la contraseña. El servidor guarda solo un hash del token.
- **Cada desbloqueo.** El mismo aviso que desbloquea la app abre la llave, así que no hay un segundo aviso. Con el token, la app pide una sesión nueva (`POST /api/auth/device-session`), copia sus cookies al WebView y carga la página, que ya abre con sesión. Si la página ya estaba abierta, le avisa con `videocatAndroidSessionRefreshed()`. Al abrir la app en frío con un acceso guardado, la página espera al desbloqueo.
- **Carpetas protegidas.** Desde la app 1.2.0 (stack 0.2.60), una carpeta protegida pide la huella antes que el PIN (`unlockProtected()`), y «Videos privados» en el menú «Más» las junta todas detrás de la huella. Se suman la primera vez que se escribe su PIN en ese teléfono: la sesión que abrió la huella lleva el teléfono, y el desbloqueo con PIN se lo anota. La contraseña sola nunca las da. Cambiar el PIN se las quita a todos los teléfonos.
- **Cuándo vuelve a pedir la contraseña.** A los 60 días de haberla escrito en el teléfono; al pulsar Salir en la app; al cerrar ese acceso en Perfil › Acceso con huella (también corta la sesión que tenga abierta); al cambiar `ADMIN_PASSWORD`; al desactivar el bloqueo o cambiar de servidor; y al agregar una huella nueva al teléfono. Un error de red, o una página de un proxy delante del servidor, no borra el acceso: la página carga como siempre.
- **En Android 10 o anterior** la llave solo la abre la huella (fuerte). El aviso ofrece «Usar el PIN del teléfono», que desbloquea la app y deja la contraseña para esa vez.
- **Origin.** Las peticiones nativas mandan las cookies del WebView y el `Origin` del servidor, como las de la página, así que pasan la comprobación de origen y un Cloudflare Access delante.

**Modo visualización** (app 1.1.0, stack 0.2.58). En el menú «Más» (y en la barra lateral en tableta), «Modo visualización» muestra si está activo y con qué brillo. Abre una hoja con «Usar este brillo» y un control de 5 % a 100 % que prueba el brillo al moverlo; moverlo activa el modo. La app fija el brillo solo de su ventana (`DisplayMode`, `screenBrightness`), también con el reproductor nativo encima. Al salir de la app el teléfono vuelve a su brillo, y al volver se aplica otra vez. El estado y el nivel se guardan en el teléfono.

**Actualizaciones desde GitHub** (app 0.5.0), para el APK instalado a mano. Mismo enfoque que la app de Conjoint, pero leyendo GitHub Releases y sin obligar:
- **Dónde busca.** En la lista de versiones del repositorio (`api.github.com/repos/reiterstahl/videocat/releases`), la `android-vX.Y.Z` más nueva que traiga `VideoCAT-Android-X.Y.Z.apk` y su `.sha256`, descargables solo desde `github.com/reiterstahl/videocat/releases/download/`. Las versiones del Companion se ignoran.
- **Cuándo.** Al abrir la app, como mucho cada 15 minutos (GitHub permite 60 consultas por hora sin cuenta), y cada 6 horas en segundo plano con `UpdateCheckJob` (JobScheduler, sobrevive a un reinicio).
- **Cómo avisa.** Con la app abierta, un diálogo «Hay una versión nueva de VideoCAT» con «Actualizar» o «Más tarde», una vez por versión. Con la app cerrada, una notificación «Ya salió VideoCAT X.Y.Z» que lleva directo a actualizar. En Android 13+ el permiso de notificaciones se pide una sola vez, al elegir «Más tarde».
- **En Ajustes de la app**, la tarjeta «Actualizaciones»: «Buscar actualizaciones», o «Actualizar a la X.Y.Z» con el avance de la descarga.
- **Antes del instalador**, la descarga tiene que coincidir con el tamaño y el SHA-256 publicados, ser este mismo paquete, con un versionCode mayor y el mismo certificado de firma que la app instalada. Después se abre el instalador de Android (FileProvider), que pide confirmar. La primera vez, Android pide además permitir que VideoCAT instale apps.
- **Google Play no lo admite.** El tipo de build `play` (igual a `release`) apaga todo esto (`BuildConfig.SELF_UPDATE = false`) y su manifiesto (`app/src/play/AndroidManifest.xml`) quita `REQUEST_INSTALL_PACKAGES`, `RECEIVE_BOOT_COMPLETED`, el proveedor de archivos de las descargas y `UpdateCheckJob`. `release-android.yml` arma el APK de GitHub con `assembleRelease` y el AAB para Play con `bundlePlay`. Mismo paquete y misma llave: Play firma con la llave del APK de GitHub (se le entregó con `play-signing-key.yml`, PEPK), así que para Android son la misma app.
- **Para probarlo en local**, sin publicar nada:
  1. Servir un `releases.json` con el formato de GitHub, la APK y su `.sha256` (por ejemplo con `python -m http.server 8082` y `adb reverse tcp:8082 tcp:8082`).
  2. Compilar la versión nueva con `-PvideocatUpdatesTest=http://localhost:8082`.
  3. Instalar una compilación vieja con lo mismo más `-PvideocatVersionCode=4 -PvideocatVersionName=0.4.9`.
  4. La tarea en segundo plano se fuerza con `adb shell cmd jobscheduler run -f app.videocat.android.debug 2601`.

**Pantalla de carga** (app 0.4.0): mientras carga la página, el gato del ícono cierra los ojos despacio. Es un vector animado (`drawable/loading_cat.xml`) trazado desde `logo_orange.png`, con el mismo fondo, tamaño y lugar que la pantalla de inicio del sistema, que le pasa el relevo sin salto. Cada párpado es una forma recortada a su ojo que baja a lo largo de la ceja y deja una rendija. Se va cuando termina la página, ante un error o a los 15 segundos. Queda por encima del panel de bloqueo, así que el aviso de huella aparece sobre el gato.
**Primera versión estable: 1.0.0** (28 nov 2026), para usuarios finales como APK en GitHub Releases, sin la marca de prerelease (sigue sin ser la «latest» del repositorio, que es la del Companion). El código es el de la 0.5.0; las instrucciones de instalación están en el README («Android app» / «App para Android»).
5. **Google Play.**
   - Ficha, política de privacidad y formulario de seguridad de datos. La app no recopila nada: todo va al servidor de cada persona.
   - Una cuenta personal nueva necesita una prueba cerrada antes de publicar (hoy, 12 testers durante 14 días).
   - Mientras tanto, el APK firmado en GitHub Releases, actualizable con Obtainium. Por ser AGPL, también podría ir a F-Droid.

## Llave de firma

Android solo acepta una actualización firmada con la misma llave que la versión instalada. Si se pierde la llave, quien instaló el APK tiene que desinstalar y volver a instalar. Para Google Play esta llave es solo la de subida: Play firma con la suya, y la de subida se puede cambiar.

Crearla una sola vez, fuera del repositorio, y guardar el archivo y las contraseñas en un gestor de contraseñas:

```sh
keytool -genkeypair -keystore videocat-android.jks -alias videocat \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=VideoCAT"
```

Cargarla como secretos del repositorio:

```sh
base64 -w0 videocat-android.jks | gh secret set ANDROID_KEYSTORE_BASE64 -R reiterstahl/videocat
gh secret set ANDROID_KEYSTORE_PASSWORD -R reiterstahl/videocat
gh secret set ANDROID_KEY_ALIAS -R reiterstahl/videocat --body videocat
gh secret set ANDROID_KEY_PASSWORD -R reiterstahl/videocat
```

Después, Actions → **Release Android app** → *Run workflow*. Con *publish* crea la release y adjunta el APK; el AAB para Play queda en los artefactos de la ejecución, y con *play* además lo sube a la prueba interna de Google Play con las notas de `apps/android/play/release-notes/` (`play.sh internal`, cuenta de servicio `PLAY_SERVICE_ACCOUNT_JSON`). El resumen de la ejecución muestra el SHA-256 del certificado, que debe ser el mismo en todas las versiones.

Para cada versión nueva, subir `versionCode` en uno y `versionName` en `apps/android/app/build.gradle.kts`.

## Compilar en local

Hace falta JDK 21 y el SDK de Android (plataforma 36). En `apps/android`:

```sh
./gradlew testDebugUnitTest lintDebug assembleDebug
```

El APK de depuración (`app.videocat.android.debug`) se instala al lado del de release y permite inspeccionar el WebView desde `chrome://inspect`. `gradle.properties` limita Gradle a 2 GB y 4 procesos.

## A tener en cuenta

- **Google Play y el servicio de reproducción.** Un servicio en primer plano de tipo `mediaPlayback` se declara en la ficha de Play (fase 5), con un video corto que lo muestre.

- **El servidor exige HTTPS fuera de `localhost`.** Con `NODE_ENV=production`, `WEB_ORIGIN` con una dirección que no sea localhost obliga a `COOKIE_SECURE=true`, y el navegador no guarda una cookie `Secure` por `http://`. Por eso en la app, como en el navegador, `http://192.168.x.x` abre la página pero no deja iniciar sesión: hace falta un dominio con certificado o un túnel. La app sí acepta `http://`, por si el servidor lo permite algún día.
- **Inicios de sesión de Google delante del servidor.** Si Cloudflare Access usa Google como proveedor, Google bloquea su inicio de sesión dentro de un WebView. El código de un solo uso por correo sí funciona.

