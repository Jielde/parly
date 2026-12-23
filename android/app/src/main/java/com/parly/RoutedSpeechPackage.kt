package com.parly

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

/**
 * Registers [RoutedSpeechModule]. It is a plain bridge module, reached from JS
 * through the same interop layer as react-native-tts, which is why this is the
 * list-returning form of a package and not a TurboModule one.
 */
class RoutedSpeechPackage : ReactPackage {

  @Deprecated("Deprecated in ReactPackage; still how a bridge module is listed.")
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
      listOf(RoutedSpeechModule(reactContext))

  override fun createViewManagers(
      reactContext: ReactApplicationContext
  ): List<ViewManager<in Nothing, in Nothing>> = emptyList()
}
