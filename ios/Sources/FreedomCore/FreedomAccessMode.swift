public enum FreedomAccessMode: Equatable, Sendable {
    case localOnly
    case authenticated

    public var canUseCloudFeatures: Bool {
        self == .authenticated
    }

    public var canUseLocalProvider: Bool {
        true
    }
}
