package com.designmasr.tawsila.links

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle

class RideLinkActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    try {
      val delivery = intent
      if (savedInstanceState != null ||
        delivery.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0 ||
        delivery.action != Intent.ACTION_VIEW
      ) return
      val uri = delivery.data ?: return

      val mainIntent = if (uri.isRideLink()) {
        RideLinkReceipts.publish(uri.toString())
        Intent(Intent.ACTION_MAIN)
      } else {
        Intent(Intent.ACTION_VIEW, uri)
      }
      mainIntent.setClassName(packageName, "com.designmasr.tawsila.MainActivity")
      mainIntent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
      startActivity(mainIntent)
    } finally {
      finish()
    }
  }

  private fun Uri.isRideLink(): Boolean {
    if (scheme != "tawsila") return false
    val authority = encodedAuthority ?: return false
    val path = encodedPath ?: return false
    if (authority == "r" && rideCodePath.matches(path)) return true

    // Request routes have an exact raw path. JS validates the receipt again at intake.
    return encodedQuery == null && encodedFragment == null && requestPath.matches("/$authority$path")
  }

  private companion object {
    val rideCodePath = Regex("/[0-9A-TV-Za-tv-z]{8}")
    const val uuid = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
    val requestPath = Regex("/(?:ride/$uuid/requests?|request/$uuid)")
  }
}
