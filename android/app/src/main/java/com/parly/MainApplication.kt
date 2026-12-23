package com.parly

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      // The autolinked packages, plus the app's own native module.
      packageList = PackageList(this).packages.apply { add(RoutedSpeechPackage()) },
    )
  }

  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)
  }
}
