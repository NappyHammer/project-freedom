// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ProjectFreedom",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "FreedomCore", targets: ["FreedomCore"])
    ],
    targets: [
        .target(name: "FreedomCore"),
        .testTarget(name: "FreedomCoreTests", dependencies: ["FreedomCore"])
    ]
)
