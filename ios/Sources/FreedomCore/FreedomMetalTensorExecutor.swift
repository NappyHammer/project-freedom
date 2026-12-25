#if canImport(Metal)
import Foundation
import Metal

public enum FreedomMetalError: Error, Equatable {
    case noCompatibleDevice
    case commandQueueUnavailable
    case shaderCompilationFailed
    case matrixDimensionsInvalid
    case tensorDataInvalid
    case bufferAllocationFailed
    case commandExecutionFailed(String)
}

/// First-party Metal matrix multiplication primitive for local inference.
///
/// Matrices use contiguous row-major Float32 storage. This intentionally exposes
/// a small, auditable device boundary rather than depending on a third-party
/// inference runtime. Higher-level transformer operations remain orchestrated
/// by Project Freedom.
public final class FreedomMetalTensorExecutor: FreedomMatrixMultiplying, @unchecked Sendable {
    private static let maximumTensorElements = 64 * 1024 * 1024
    private let device: MTLDevice
    private let queue: MTLCommandQueue
    private let pipeline: MTLComputePipelineState

    private static let shader = """
    #include <metal_stdlib>
    using namespace metal;

    kernel void freedom_matmul(
        device const float *lhs [[buffer(0)]],
        device const float *rhs [[buffer(1)]],
        device float *output [[buffer(2)]],
        constant uint &rows [[buffer(3)]],
        constant uint &columns [[buffer(4)]],
        constant uint &inner [[buffer(5)]],
        uint2 gid [[thread_position_in_grid]]
    ) {
        const uint row = gid.y;
        const uint column = gid.x;
        if (row >= rows || column >= columns) return;
        float sum = 0.0f;
        for (uint k = 0; k < inner; ++k) {
            sum += lhs[row * inner + k] * rhs[k * columns + column];
        }
        output[row * columns + column] = sum;
    }
    """

    public init(device: MTLDevice? = MTLCreateSystemDefaultDevice()) throws {
        guard let device else { throw FreedomMetalError.noCompatibleDevice }
        guard let queue = device.makeCommandQueue() else {
            throw FreedomMetalError.commandQueueUnavailable
        }
        let library: MTLLibrary
        do {
            library = try device.makeLibrary(source: Self.shader, options: nil)
        } catch {
            throw FreedomMetalError.shaderCompilationFailed
        }
        guard let function = library.makeFunction(name: "freedom_matmul") else {
            throw FreedomMetalError.shaderCompilationFailed
        }
        do {
            self.pipeline = try device.makeComputePipelineState(function: function)
        } catch {
            throw FreedomMetalError.shaderCompilationFailed
        }
        self.device = device
        self.queue = queue
    }

    /// Computes [rows, inner] × [inner, columns] -> [rows, columns].
    public func multiply(
        lhs: [Float],
        rhs: [Float],
        rows: Int,
        inner: Int,
        columns: Int
    ) throws -> [Float] {
        guard rows > 0, inner > 0, columns > 0,
              rows <= Int(UInt32.max), inner <= Int(UInt32.max),
              columns <= Int(UInt32.max),
              rows <= Int.max / inner, inner <= Int.max / columns,
              rows <= Int.max / columns,
              lhs.count == rows * inner, rhs.count == inner * columns,
              lhs.count <= Self.maximumTensorElements,
              rhs.count <= Self.maximumTensorElements,
              rows * columns <= Self.maximumTensorElements else {
            throw FreedomMetalError.matrixDimensionsInvalid
        }
        guard lhs.allSatisfy(\.isFinite), rhs.allSatisfy(\.isFinite) else {
            throw FreedomMetalError.tensorDataInvalid
        }

        let lhsBytes = lhs.count * MemoryLayout<Float>.stride
        let rhsBytes = rhs.count * MemoryLayout<Float>.stride
        let outputCount = rows * columns
        let outputBytes = outputCount * MemoryLayout<Float>.stride
        guard let lhsBuffer = lhs.withUnsafeBytes({ raw in
            device.makeBuffer(bytes: raw.baseAddress!, length: lhsBytes, options: .storageModeShared)
        }),
        let rhsBuffer = rhs.withUnsafeBytes({ raw in
            device.makeBuffer(bytes: raw.baseAddress!, length: rhsBytes, options: .storageModeShared)
        }),
        let outputBuffer = device.makeBuffer(length: outputBytes, options: .storageModeShared) else {
            throw FreedomMetalError.bufferAllocationFailed
        }

        var rowCount = UInt32(rows)
        var columnCount = UInt32(columns)
        var innerCount = UInt32(inner)
        guard let commandBuffer = queue.makeCommandBuffer(),
              let encoder = commandBuffer.makeComputeCommandEncoder() else {
            throw FreedomMetalError.commandExecutionFailed("Could not create a Metal command encoder.")
        }
        encoder.setComputePipelineState(pipeline)
        encoder.setBuffer(lhsBuffer, offset: 0, index: 0)
        encoder.setBuffer(rhsBuffer, offset: 0, index: 1)
        encoder.setBuffer(outputBuffer, offset: 0, index: 2)
        encoder.setBytes(&rowCount, length: MemoryLayout<UInt32>.stride, index: 3)
        encoder.setBytes(&columnCount, length: MemoryLayout<UInt32>.stride, index: 4)
        encoder.setBytes(&innerCount, length: MemoryLayout<UInt32>.stride, index: 5)

        let group = MTLSize(width: 8, height: 8, depth: 1)
        let groups = MTLSize(
            width: (columns + 7) / 8,
            height: (rows + 7) / 8,
            depth: 1
        )
        encoder.dispatchThreadgroups(groups, threadsPerThreadgroup: group)
        encoder.endEncoding()
        commandBuffer.commit()
        commandBuffer.waitUntilCompleted()
        guard commandBuffer.status == .completed else {
            throw FreedomMetalError.commandExecutionFailed(
                commandBuffer.error?.localizedDescription ?? "Metal command buffer did not complete."
            )
        }

        let pointer = outputBuffer.contents().bindMemory(to: Float.self, capacity: outputCount)
        let result = Array(UnsafeBufferPointer(start: pointer, count: outputCount))
        guard result.allSatisfy(\.isFinite) else {
            throw FreedomMetalError.tensorDataInvalid
        }
        return result
    }
}
#endif
