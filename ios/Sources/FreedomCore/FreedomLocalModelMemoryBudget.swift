import Foundation

/// Conservative on-device inference limits derived from physical RAM.
/// These limits are guardrails, not a promise that every model below the
/// byte ceiling will fit alongside the operating system and other apps.
public struct FreedomLocalModelMemoryBudget: Equatable, Sendable {
    public let maximumModelBytes: Int64
    public let maximumDecodedElements: Int
    public let maximumKVCacheBytes: Int
    public let maximumMetalCacheBytes: Int

    public static func recommended(physicalMemory: UInt64) -> Self {
        let mib: UInt64 = 1024 * 1024
        let minimumModel = 512 * mib
        let maximumModel = 2 * 1024 * mib
        let minimumDecoded: UInt64 = 2 * 1024 * 1024
        let maximumDecoded: UInt64 = 16 * 1024 * 1024
        let minimumKV = 64 * mib
        let maximumKV = 256 * mib
        let minimumMetal = 64 * mib
        let maximumMetal = 256 * mib

        let modelBytes = min(maximumModel, max(minimumModel, physicalMemory / 4))
        let decodedElements = min(maximumDecoded, max(minimumDecoded, physicalMemory / 512))
        let kvBytes = min(maximumKV, max(minimumKV, physicalMemory / 64))
        let metalBytes = min(maximumMetal, max(minimumMetal, physicalMemory / 32))

        return Self(
            maximumModelBytes: Int64(modelBytes),
            maximumDecodedElements: Int(decodedElements),
            maximumKVCacheBytes: Int(kvBytes),
            maximumMetalCacheBytes: Int(metalBytes)
        )
    }
}
