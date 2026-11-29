package app.videocat.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceLoginTest {
    private val token = "t".repeat(43)

    @Test
    fun readsTheRegistration() {
        val enrollment = DeviceLogin.parseEnrollment(
            """{"id":"7d0c6f2e-1f43-4c55-9a51-4c3b0d0f8a11","token":"$token","expiresAt":"2027-01-27T12:00:00.250Z","protectedFolders":true,"days":60}"""
        )!!
        assertEquals("7d0c6f2e-1f43-4c55-9a51-4c3b0d0f8a11", enrollment.id)
        assertEquals(token, enrollment.token)
        assertEquals(1801051200250L, enrollment.expiresAtMs)
        assertTrue(enrollment.protectedFolders)
    }

    @Test
    fun refusesARegistrationWithoutItsParts() {
        assertNull(DeviceLogin.parseEnrollment("""{"id":"x","token":"short","expiresAt":"2027-01-27T12:00:00.000Z"}"""))
        assertNull(DeviceLogin.parseEnrollment("""{"id":"x","token":"$token","expiresAt":"tomorrow"}"""))
        assertNull(DeviceLogin.parseEnrollment("<html>Sign in</html>"))
    }

    @Test
    fun onlyVideoCatsOwnNoForgetsTheSignIn() {
        assertEquals(DeviceLogin.SignIn.Ok(true), DeviceLogin.parseSignIn(200, """{"ok":true,"protectedFolders":true}"""))
        assertEquals(DeviceLogin.SignIn.Rejected("expired"), DeviceLogin.parseSignIn(401, """{"message":"Sign in with the password again","reason":"expired"}"""))
        // A sign-in page or a proxy in front of the server, or no network: try again next time.
        assertEquals(DeviceLogin.SignIn.Failed, DeviceLogin.parseSignIn(401, "<html>Cloudflare Access</html>"))
        assertEquals(DeviceLogin.SignIn.Failed, DeviceLogin.parseSignIn(302, ""))
        assertEquals(DeviceLogin.SignIn.Failed, DeviceLogin.parseSignIn(429, """{"message":"Too many sign-in attempts"}"""))
    }

    @Test
    fun readsTheServersDates() {
        assertEquals(0L, Iso8601.parseMillis("1970-01-01T00:00:00.000Z"))
        assertEquals(1801051200000L, Iso8601.parseMillis("2027-01-27T12:00:00Z"))
        assertNull(Iso8601.parseMillis("2027-01-27 12:00"))
    }
}
