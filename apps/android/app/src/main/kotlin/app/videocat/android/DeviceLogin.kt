package app.videocat.android

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import android.webkit.CookieManager
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.core.content.edit
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Signing in with the fingerprint instead of the password. With the lock on, after the password
 * the server gives this phone a token (POST /api/auth/devices) that opens a new session for 60
 * days (POST /api/auth/device-session), and the protected folders once the PIN was typed here.
 *
 * The token is kept encrypted with a key of Android's Keystore that only the fingerprint (or the
 * phone's PIN) opens, once per use, and that a new fingerprint added to the phone destroys: the
 * password is asked again then. The unlock prompt opens the key, so one fingerprint unlocks the
 * app and signs in.
 */
object DeviceLogin {
    private const val FILE = "device_login"
    private const val KEY_ORIGIN = "origin"
    private const val KEY_ID = "id"
    private const val KEY_IV = "iv"
    private const val KEY_SECRET = "secret"
    private const val KEY_EXPIRES = "expires_at"
    private const val KEY_ALIAS = "videocat_device_login"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val TIMEOUT_MS = 10_000


    /** The phone's fingerprint (a strong one), or its PIN, pattern or password (Android 11+). */
    val authenticators: Int
        get() = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) BIOMETRIC_STRONG or DEVICE_CREDENTIAL else BIOMETRIC_STRONG

    data class Stored(val origin: String, val id: String, val iv: ByteArray, val secret: ByteArray, val expiresAtMs: Long)

    data class Enrollment(val id: String, val token: String, val expiresAtMs: Long, val protectedFolders: Boolean)

    sealed class SignIn {
        data class Ok(val protectedFolders: Boolean) : SignIn()
        /** The server said no (expired, revoked, unknown): the password is needed again. */
        data class Rejected(val reason: String) : SignIn()
        /** Could not ask (no network, a sign-in page in front of the server): try again later. */
        data object Failed : SignIn()
    }

    // The token the last unlock opened, until the main screen trades it for a session.
    @Volatile
    private var opened: Pair<String, String>? = null

    fun canUse(context: Context): Boolean =
        BiometricManager.from(context).canAuthenticate(authenticators) == BiometricManager.BIOMETRIC_SUCCESS

    /** The token kept for [origin], while it has not expired. */
    fun stored(context: Context, origin: String?): Stored? {
        val prefs = prefs(context)
        val savedOrigin = prefs.getString(KEY_ORIGIN, null) ?: return null
        if (origin == null || savedOrigin != origin) return null
        val expires = prefs.getLong(KEY_EXPIRES, 0)
        if (expires <= System.currentTimeMillis()) return null
        return Stored(
            savedOrigin,
            prefs.getString(KEY_ID, null) ?: return null,
            decode(prefs.getString(KEY_IV, null)) ?: return null,
            decode(prefs.getString(KEY_SECRET, null)) ?: return null,
            expires
        )
    }

    /** The registration this phone had, to close it when it registers again. */
    fun lastId(context: Context): String? = prefs(context).getString(KEY_ID, null)

    /** Forgets the token and its key (lock off, another server, Salir, rejected by the server). */
    fun forget(context: Context) {
        opened = null
        prefs(context).edit { clear() }
        try {
            keyStore().deleteEntry(KEY_ALIAS)
        } catch (_: GeneralSecurityException) {
        } catch (_: IOException) {
        }
    }

    /** Forgets the token and closes it on the server too, in the background (lock off, another server). */
    fun forgetAndRevoke(context: Context) {
        val origin = prefs(context).getString(KEY_ORIGIN, null)
        val id = lastId(context)
        forget(context)
        if (origin != null && id != null) Thread { revoke(origin, id) }.start()
    }

    /** A cipher ready to encrypt a new token, to be opened by the fingerprint prompt; null when the phone cannot. */
    fun encryptCipher(): Cipher? = try {
        Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, newKey()) }
    } catch (_: GeneralSecurityException) {
        null
    } catch (_: IllegalStateException) {
        // No fingerprint on the phone (Android 10 and earlier need one for such a key).
        null
    }

    /** A cipher to open the kept token; null, and the token forgotten, when a new fingerprint destroyed its key. */
    fun decryptCipher(context: Context, stored: Stored): Cipher? {
        return try {
            val key = keyStore().getKey(KEY_ALIAS, null) as? SecretKey ?: run { forget(context); return null }
            Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, stored.iv)) }
        } catch (_: KeyPermanentlyInvalidatedException) {
            forget(context)
            null
        } catch (_: GeneralSecurityException) {
            null
        } catch (_: IOException) {
            null
        }
    }

    /** Keeps [enrollment]'s token, encrypted with the cipher the fingerprint just opened. */
    fun save(context: Context, origin: String, enrollment: Enrollment, cipher: Cipher): Boolean = try {
        val secret = cipher.doFinal(enrollment.token.toByteArray(Charsets.UTF_8))
        prefs(context).edit {
            putString(KEY_ORIGIN, origin)
            putString(KEY_ID, enrollment.id)
            putString(KEY_IV, encode(cipher.iv))
            putString(KEY_SECRET, encode(secret))
            putLong(KEY_EXPIRES, enrollment.expiresAtMs)
        }
        true
    } catch (_: GeneralSecurityException) {
        false
    }

    /** Opens the kept token with the cipher the unlock prompt opened; the main screen takes it. */
    fun open(stored: Stored, cipher: Cipher): Boolean = try {
        opened = stored.id to String(cipher.doFinal(stored.secret), Charsets.UTF_8)
        true
    } catch (_: GeneralSecurityException) {
        false
    }

    /** The token the last unlock opened, once. */
    fun take(): Pair<String, String>? = opened.also { opened = null }

    /** Drops an opened token nobody used (the app locked again). */
    fun clearOpened() {
        opened = null
    }

    // --- The server ---

    /** Registers this phone; needs the session the password just opened (the WebView's cookies). */
    fun enroll(origin: String, name: String, replaces: String?): Enrollment? {
        val body = JSONObject().put("name", name).apply { if (replaces != null) put("replaces", replaces) }
        val (code, text) = post(origin, "/api/auth/devices", body, withCookies = true) ?: return null
        return if (code == 200) parseEnrollment(text) else null
    }

    /** Trades the token for a session (and the protected folders, when this phone has them). */
    fun signIn(origin: String, id: String, token: String): SignIn {
        val body = JSONObject().put("id", id).put("token", token)
        val (code, text) = post(origin, "/api/auth/device-session", body, withCookies = true) ?: return SignIn.Failed
        return parseSignIn(code, text)
    }

    /** Closes this phone's registration on the server (best effort: it also expires by itself). */
    fun revoke(origin: String, id: String) {
        request(origin, "DELETE", "/api/auth/devices/$id", null, withCookies = true)
    }

    fun parseEnrollment(text: String): Enrollment? = try {
        val json = JSONObject(text)
        val id = json.getString("id")
        val token = json.getString("token")
        val expires = Iso8601.parseMillis(json.getString("expiresAt")) ?: return null
        if (id.isBlank() || token.length < 32) null else Enrollment(id, token, expires, json.optBoolean("protectedFolders", false))
    } catch (_: JSONException) {
        null
    }

    fun parseSignIn(code: Int, text: String): SignIn {
        val json = try {
            JSONObject(text)
        } catch (_: JSONException) {
            null
        }
        return when {
            code == 200 && json?.optBoolean("ok") == true -> SignIn.Ok(json.optBoolean("protectedFolders", false))
            // Only VideoCAT's own answer counts as a no; a page from a proxy in front does not.
            code == 401 && json?.has("reason") == true -> SignIn.Rejected(json.optString("reason"))
            else -> SignIn.Failed
        }
    }

    /** "Google Pixel 8": how the phone shows in Perfil on the website. */
    fun deviceName(): String {
        val maker = Build.MANUFACTURER.orEmpty().replaceFirstChar { it.uppercase() }
        val model = Build.MODEL.orEmpty()
        val name = if (model.startsWith(maker, ignoreCase = true)) model else "$maker $model"
        return name.trim().ifEmpty { "Android" }.take(80)
    }

    private fun post(origin: String, path: String, body: JSONObject, withCookies: Boolean) =
        request(origin, "POST", path, body.toString(), withCookies)

    // The session's cookies go along (and the server's new ones come back to the WebView), with the
    // server's own Origin, as the page's requests have.
    private fun request(origin: String, method: String, path: String, body: String?, withCookies: Boolean): Pair<Int, String>? {
        val cookies = CookieManager.getInstance()
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL("$origin$path").openConnection() as HttpURLConnection).apply {
                requestMethod = method
                instanceFollowRedirects = false
                connectTimeout = TIMEOUT_MS
                readTimeout = TIMEOUT_MS
                useCaches = false
                setRequestProperty("Origin", origin)
                setRequestProperty("Accept", "application/json")
                if (withCookies) cookies.getCookie(origin)?.let { setRequestProperty("Cookie", it) }
                if (body != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                    outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                }
            }
            val code = connection.responseCode
            connection.headerFields["Set-Cookie"]?.forEach { cookies.setCookie(origin, it) }
            cookies.flush()
            val stream = if (code >= 400) connection.errorStream else connection.inputStream
            code to (stream?.bufferedReader()?.use { it.readText().take(64 * 1024) } ?: "")
        } catch (_: IOException) {
            null
        } finally {
            connection?.disconnect()
        }
    }

    private fun newKey(): SecretKey {
        val store = keyStore()
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { store.deleteEntry(KEY_ALIAS) }
        val spec = KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)
            .apply {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    // Every use needs the fingerprint or the phone's PIN, right then.
                    setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
                }
            }
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun prefs(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    private fun encode(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)

    private fun decode(text: String?): ByteArray? = text?.let {
        try {
            Base64.decode(it, Base64.NO_WRAP)
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}

/** The server's dates (Date.toJSON: 2027-01-27T12:00:00.000Z) as milliseconds. */
object Iso8601 {
    private val pattern = Regex("""^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3})\d*)?Z$""")

    fun parseMillis(text: String): Long? {
        val match = pattern.matchEntire(text.trim()) ?: return null
        val parts = match.groupValues
        val calendar = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("UTC")).apply {
            clear()
            set(parts[1].toInt(), parts[2].toInt() - 1, parts[3].toInt(), parts[4].toInt(), parts[5].toInt(), parts[6].toInt())
        }
        val millis = parts[7].takeIf { it.isNotEmpty() }?.padEnd(3, '0')?.toInt() ?: 0
        return calendar.timeInMillis + millis
    }
}
