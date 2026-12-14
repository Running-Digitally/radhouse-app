package com.runningdigitally.radhouse

import android.util.Base64
import android.webkit.CookieManager
import android.webkit.WebStorage
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewFeature
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.ReactPackage
import com.facebook.react.module.annotations.ReactModule
import com.facebook.react.bridge.*
import com.facebook.react.uimanager.ViewManager
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.TimeUnit

private data class Workspace(val origin: String, val url: HttpUrl, val tab: String = UUID.randomUUID().toString())

@ReactModule(name = "RadhouseHTTP")
class RadhouseHTTP(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "RadhouseHTTP"
  @Volatile private var workspace: Workspace? = null

  private var stream: Pair<String, Call>? = null
  private fun disconnect() {
    stream?.second?.cancel()
    stream = null
  }
  @ReactMethod fun addListener(name: String) {}
  @ReactMethod fun removeListeners(count: Int) {}
  @ReactMethod fun stopReplyStream(listener: String) {
    if (stream?.first == listener) disconnect()
  }

  @ReactMethod fun startReplyStream(tab: String, requestId: String, listener: String,
      access: String, local: String, promise: Promise) {
    val app = workspace
    if (app == null || app.tab != tab || local.isEmpty() || !safe(access,16384) ||
        !safe(local,200) || !Regex("[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}").matches(requestId)) {
      promise.reject("denied","Invalid reply session"); return
    }
    disconnect()
    val builder = Request.Builder().url(app.origin + "/chat/messages/" + requestId + "/events")
      .header("Accept","text/event-stream").header("Cache-Control","no-cache")
      .header("Origin",app.origin).header("X-Radhouse-Browser-Tab",tab)
      .header("Cookie","radhouse_session=$local")
    if (access.isNotEmpty()) builder.header("cf-access-token",access)
    val call = streamClient.newCall(builder.build())
    stream = listener to call
    call.enqueue(object: okhttp3.Callback {
      override fun onFailure(call: Call, e: IOException) { promise.resolve(0) }
      override fun onResponse(call: Call, response: Response) {
        response.use {
          if (response.code == 200 && response.header("Content-Type")?.substringBefore(';')?.trim()?.lowercase() == "text/event-stream") {
            try {
              val body = response.body?.byteStream() ?: return promise.resolve(0)
              val buffer = ByteArray(16384)
              var total = 0
              while (!call.isCanceled() && workspace === app) {
                val size = body.read(buffer)
                if (size < 0 || total + size > 8388608) break
                total += size
                val event = Arguments.createMap()
                event.putString("listener",listener)
                event.putString("bytes",Base64.encodeToString(buffer,0,size,Base64.NO_WRAP))
                reactApplicationContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                  .emit("RadhouseReply",event)
              }
            } catch (_: IOException) { /* History remains authoritative. */ }
          }
          promise.resolve(response.code)
        }
      }
    })
  }

  @ReactMethod fun activate(origin: String, promise: Promise) {
    val url = origin.toHttpUrlOrNull()
    if (url == null || !url.isHttps || url.host == "login.cloudflareaccess.org" ||
        url.username.isNotEmpty() || url.password.isNotEmpty() || url.encodedPath != "/" ||
        url.query != null || url.fragment != null || url.toString() != origin + "/") {
      promise.reject("denied", "Invalid HTTPS origin"); return
    }
    val next = Workspace(origin, url)
    disconnect()
    workspace = next
    promise.resolve(next.tab)
  }

  internal fun isCurrentCanvas(url: String): Boolean {
    val app = workspace ?: return false
    return url == app.origin + "/mobile/browser?tab=" + app.tab
  }

  private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
    .cookieJar(CookieJar.NO_COOKIES).cache(null).callTimeout(70,TimeUnit.SECONDS)
    .readTimeout(65,TimeUnit.SECONDS).build()
  // Do not transparently replay a write whose acknowledgement was lost.
  private val streamClient = client.newBuilder().retryOnConnectionFailure(false).callTimeout(10, TimeUnit.MINUTES).build()
  private val terminalClient = client.newBuilder().retryOnConnectionFailure(false).build()
  @ReactMethod fun randomBytes(promise: Promise) {
    val bytes = ByteArray(32)
    try { SecureRandom().nextBytes(bytes); promise.resolve(Base64.encodeToString(bytes,Base64.NO_WRAP)) }
    catch (_: Exception) { promise.reject("random_failed","Secure random unavailable") }
    finally { bytes.fill(0) }
  }
  private fun safe(value: String, limit: Int) = value.length <= limit && value.none { it == '\r' || it == '\n' || it == ';' }
  private val transfer = Regex("https://login[.]cloudflareaccess[.]org/transfer/[a-zA-Z0-9_-]{43}=")
  @ReactMethod fun request(tab: String, raw: String, method: String, access: String, local: String,
                           csrf: String, body: String, promise: Promise) {
    val app = workspace
    val url = raw.toHttpUrlOrNull()
    if (app == null || app.tab != tab || url == null || !url.isHttps || url.fragment != null ||
      url.username.isNotEmpty() || url.password.isNotEmpty() || url.toString() != raw ||
      method !in listOf("GET","POST","PUT","DELETE") || !safe(access,16384) ||
      !safe(local,200) || !safe(csrf,200) || body.toByteArray().size > 262144) {
      promise.reject("denied","Request not allowed"); return
    }
    val sameOrigin = url.host == app.url.host && url.port == app.url.port
    val polling = transfer.matches(raw) && method == "GET" && access.isEmpty() &&
      local.isEmpty() && csrf.isEmpty() && body.isEmpty()
    if (!sameOrigin && !polling) {
      promise.reject("denied","Request not allowed"); return
    }
    val request = Request.Builder().url(url).header("Accept","application/json")
    if (sameOrigin) {
      if (access.isNotEmpty()) request.header("cf-access-token",access)
      request.header("Origin",app.origin).header("X-Radhouse-Browser-Tab",app.tab)
      if (local.isNotEmpty()) request.header("Cookie","radhouse_session=$local")
      if (csrf.isNotEmpty()) request.header("x-radhouse-csrf",csrf)
    }
    if (method != "GET") request.method(method, body.toRequestBody("application/json".toMediaType()))
    val singleAttempt = url.encodedPath.startsWith("/chat/terminal/") ||
      url.encodedPath == "/auth/reauthenticate" || url.encodedPath.startsWith("/auth/skill-security") ||
      url.encodedPath == "/connections/skills"
    val transport = if (singleAttempt) terminalClient else client
    transport.newCall(request.build()).enqueue(object: okhttp3.Callback {
      override fun onFailure(call: Call, e: IOException) { promise.reject("network_failed","Could not complete secure request") }
      override fun onResponse(call: Call, response: Response) {
        response.use {
          try {
            promise.resolve(responseData(it, url))
          } catch (_: Exception) { promise.reject("network_failed","Could not complete secure request") }
        }
      }
    })
  }
  private fun responseData(response: Response, url: HttpUrl): WritableMap {
    val source = response.body?.source() ?: throw IOException()
    if (source.request(4194305)) throw IOException()
    val result = Arguments.createMap()
    result.putInt("status",response.code)
    result.putString("body",source.readUtf8())
    result.putString("serviceKey",response.header("service-public-key") ?: "")
    result.putString("contentType",response.header("Content-Type") ?: "")
    result.putString("sessionToken",sessionToken(response,url))
    return result
  }
  private fun sessionToken(response: Response, url: HttpUrl): String {
    if (response.request.method != "POST" || url.encodedPath != "/auth/login" || response.code != 200) return ""
    return Cookie.parseAll(url,response.headers).firstOrNull { cookie ->
      cookie.name == "radhouse_session" && cookie.domain == url.host && cookie.path == "/" &&
        cookie.secure && cookie.httpOnly && cookie.hostOnly
    }?.value ?: ""
  }
  @ReactMethod fun syncCookies(tab: String, access: String, local: String, promise: Promise) {
    val app = workspace
    if (app == null || app.tab != tab || local.isEmpty() || !safe(access,16384) || !safe(local,200)) {
      promise.reject("denied","Invalid viewer session"); return
    }
    UiThreadUtil.runOnUiThread {
      val store = CookieManager.getInstance()
      fun installLocal() {
        store.setCookie(app.origin, "radhouse_session=$local; Path=/; Secure; HttpOnly; SameSite=Strict") { ok ->
          if (ok) promise.resolve(null) else promise.reject("cookies_failed","Viewer session unavailable")
        }
      }
      if (access.isEmpty()) installLocal()
      else store.setCookie(app.origin, "CF_Authorization=$access; Path=/; Secure; HttpOnly; SameSite=Strict") { ok ->
        if (ok) installLocal() else promise.reject("cookies_failed","Viewer session unavailable")
      }
    }
  }
  @ReactMethod fun clearCookies(releaseBinding: Boolean, promise: Promise) {
    disconnect()
    if (releaseBinding) workspace = null
    UiThreadUtil.runOnUiThread {
      val storage = WebStorage.getInstance()
      val cookies = CookieManager.getInstance()
      fun clearCookies() {
        cookies.removeAllCookies { cookies.flush(); promise.resolve(null) }
      }
      if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
        WebStorageCompat.deleteBrowsingData(storage) { clearCookies() }
      } else {
        storage.deleteAllData()
        clearCookies()
      }
    }
  }
}
class RadhouseHTTPPackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(RadhouseHTTP(context))
  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*,*>> = emptyList()
}
