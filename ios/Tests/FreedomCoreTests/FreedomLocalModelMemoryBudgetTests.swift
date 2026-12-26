import XCTest
@testable import FreedomCore

final class FreedomLocalModelMemoryBudgetTests: XCTestCase {
    func testSixGigabyteDeviceGetsConservativeBudgets() {
        let budget = FreedomLocalModelMemoryBudget.recommended(
            physicalMemory: 6 * 1024 * 1024 * 1024
        )
        XCTAssertEqual(budget.maximumModelBytes, 1536 * 1024 * 1024)
        XCTAssertEqual(budget.maximumDecodedElements, 12_582_912)
        XCTAssertEqual(budget.maximumKVCacheBytes, 96 * 1024 * 1024)
        XCTAssertEqual(budget.maximumMetalCacheBytes, 192 * 1024 * 1024)
    }

    func testBudgetsIncreaseWithMemoryButRespectCaps() {
        let four = FreedomLocalModelMemoryBudget.recommended(
            physicalMemory: 4 * 1024 * 1024 * 1024
        )
        let eight = FreedomLocalModelMemoryBudget.recommended(
            physicalMemory: 8 * 1024 * 1024 * 1024
        )
        XCTAssertLessThan(four.maximumModelBytes, eight.maximumModelBytes)
        XCTAssertLessThan(four.maximumKVCacheBytes, eight.maximumKVCacheBytes)
        XCTAssertEqual(eight.maximumModelBytes, 2 * 1024 * 1024 * 1024)
        XCTAssertEqual(eight.maximumDecodedElements, 16 * 1024 * 1024)
        XCTAssertEqual(eight.maximumKVCacheBytes, 128 * 1024 * 1024)
        XCTAssertEqual(eight.maximumMetalCacheBytes, 256 * 1024 * 1024)
    }

    func testExtremelyLargeMemoryReportCannotOverflowTheBudgets() {
        let budget = FreedomLocalModelMemoryBudget.recommended(physicalMemory: UInt64.max)
        XCTAssertEqual(budget.maximumModelBytes, 2 * 1024 * 1024 * 1024)
        XCTAssertEqual(budget.maximumDecodedElements, 16 * 1024 * 1024)
        XCTAssertEqual(budget.maximumKVCacheBytes, 256 * 1024 * 1024)
        XCTAssertEqual(budget.maximumMetalCacheBytes, 256 * 1024 * 1024)
    }

    func testZeroMemoryMetadataUsesSafeMinimums() {
        let budget = FreedomLocalModelMemoryBudget.recommended(physicalMemory: 0)
        XCTAssertEqual(budget.maximumModelBytes, 512 * 1024 * 1024)
        XCTAssertEqual(budget.maximumDecodedElements, 2 * 1024 * 1024)
        XCTAssertEqual(budget.maximumKVCacheBytes, 64 * 1024 * 1024)
        XCTAssertEqual(budget.maximumMetalCacheBytes, 64 * 1024 * 1024)
    }
}
