package dev.dssh.app

import java.security.MessageDigest
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidUpdateVerificationTest {
    @Test
    fun rejectsAnAlteredApkOrMalformedChecksum() {
        val sha256 = MessageDigest.getInstance("SHA-256")
        val valid = "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD  dssh.apk\n"
        assertTrue(matchesChecksum(valid, sha256.digest("abc".toByteArray())))
        assertFalse(matchesChecksum(valid, sha256.digest("abd".toByteArray())))
        assertFalse(matchesChecksum("invalid  dssh.apk", sha256.digest("abc".toByteArray())))
    }

    @Test
    fun rejectsDifferentMissingOrAdditionalSigners() {
        val first = byteArrayOf(1, 2)
        val second = byteArrayOf(3, 4)
        assertTrue(sameSigners(listOf(first, second), listOf(second.copyOf(), first.copyOf())))
        assertFalse(sameSigners(listOf(first), listOf(second)))
        assertFalse(sameSigners(listOf(first), listOf(first, second)))
        assertFalse(sameSigners(listOf(first), emptyList()))
        assertFalse(sameSigners(emptyList(), emptyList()))
    }
}
