package expo.modules.glint

import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The door to AppUpdate for src/r3/update. Types: src/Update.ts. Errors reject with E_UPDATE_*. */
class UpdateModule : Module() {
  private val news: (Map<String, Any?>) -> Unit = { this@UpdateModule.sendEvent("onUpdate", it) }
  private val context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("GlintUpdate")

    Events("onUpdate")

    OnCreate {
      AppUpdate.listener = news
      AppUpdate.activity = { appContext.currentActivity }
    }

    OnDestroy {
      if (AppUpdate.listener === news) {
        AppUpdate.listener = null
        AppUpdate.activity = null
      }
    }

    OnActivityEntersForeground { appContext.reactContext?.let { AppUpdate.cameToFront(it) } }

    OnActivityEntersBackground { AppUpdate.inFront = false }

    Function("status") { AppUpdate.status(context) }

    AsyncFunction("look") Coroutine { -> AppUpdate.look(context) }

    Function("have") { offer: UpdateOfferRecord -> AppUpdate.have(context, offer.offer()) }

    AsyncFunction("tidy") { keep: UpdateOfferRecord? -> AppUpdate.tidy(context, keep?.offer()) }

    AsyncFunction("download") Coroutine { offer: UpdateOfferRecord, wifiOnly: Boolean -> AppUpdate.download(context, offer.offer(), wifiOnly) }

    Function("stop") { AppUpdate.stop() }

    Function("openSetting") { AppUpdate.openSetting(context, appContext.currentActivity) }

    AsyncFunction("install") Coroutine { offer: UpdateOfferRecord -> AppUpdate.install(context, offer.offer(), quiet = false) }

    Function("arm") { offer: UpdateOfferRecord -> AppUpdate.arm(context, offer.offer()) }
  }
}
