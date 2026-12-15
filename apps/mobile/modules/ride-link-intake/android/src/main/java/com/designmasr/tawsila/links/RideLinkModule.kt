package com.designmasr.tawsila.links

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID

internal object RideLinkReceipts {
  private val lock = Any()
  private var pending: Map<String, String>? = null
  private val observers = mutableSetOf<() -> Unit>()

  fun publish(uri: String) {
    val listeners = synchronized(lock) {
      pending = mapOf("deliveryId" to UUID.randomUUID().toString(), "uri" to uri)
      observers.toList()
    }
    listeners.forEach { it() }
  }

  fun take(): Map<String, String>? = synchronized(lock) {
    val receipt = pending
    pending = null
    receipt
  }

  fun clear() {
    synchronized(lock) { pending = null }
  }

  fun addObserver(observer: () -> Unit) {
    synchronized(lock) { observers.add(observer) }
  }

  fun removeObserver(observer: () -> Unit) {
    synchronized(lock) { observers.remove(observer) }
  }
}

class RideLinkModule : Module() {
  private val notifyReceiptAvailable: () -> Unit = { sendEvent(receiptAvailable) }

  override fun definition() = ModuleDefinition {
    Name("RideLinkIntake")
    Events(receiptAvailable)

    Function("take") { RideLinkReceipts.take() }
    Function("clear") { RideLinkReceipts.clear() }

    OnStartObserving(receiptAvailable) { RideLinkReceipts.addObserver(notifyReceiptAvailable) }
    OnStopObserving(receiptAvailable) { RideLinkReceipts.removeObserver(notifyReceiptAvailable) }
    OnDestroy { RideLinkReceipts.removeObserver(notifyReceiptAvailable) }
  }

  private companion object {
    const val receiptAvailable = "onReceiptAvailable"
  }
}
