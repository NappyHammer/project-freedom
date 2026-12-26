#if canImport(Metal)
import Foundation
import Metal

public enum FreedomMetalError: Error, Equatable {
    case noCompatibleDevice
    case commandQueueUnavailable
    case shaderCompilationFailed
    case matrixDimensionsInvalid
    case tensorDataInvalid
    case invalidCacheBudget
    case bufferAllocationFailed
    case commandExecutionFailed(String)
}

/// First-party Metal matrix multiplication primitive for local inference.
///
/// Matrices use contiguous row-major Float32 storage. This intentionally exposes
/// a small, auditable device boundary rather than depending on a third-party
/// inference runtime. Higher-level transformer operations remain orchestrated
/// by Project Freedom.
public final class FreedomMetalTensorExecutor: FreedomMatrixMultiplying, FreedomQ4KMatrixVectorExecuting, FreedomQ5KMatrixVectorExecuting, FreedomQ6KMatrixVectorExecuting, @unchecked Sendable {
    private static let maximumTensorElements = 64 * 1024 * 1024
    private let device: MTLDevice
    private let queue: MTLCommandQueue
    private let pipeline: MTLComputePipelineState
    private let q4kPipeline: MTLComputePipelineState
    private let q5kPipeline: MTLComputePipelineState?
    private let q6kPipeline: MTLComputePipelineState?
    private let q4kCacheNamespace: String?
    private let q4kBufferLock = NSLock()
    private var q4kBuffers: [String: MTLBuffer] = [:]
    private var q4kBufferBytes = 0
    private var q5kBuffers: [String: MTLBuffer] = [:]
    private var q5kBufferBytes = 0
    private var q6kBuffers: [String: MTLBuffer] = [:]
    private var q6kBufferBytes = 0
    private static let defaultMaximumCachedTensorBytes = 512 * 1024 * 1024
    private let maximumCachedTensorBytes: Int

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

    

    inline uint2 freedom_q4k_scale_min(device const uchar *packed, uint index) {
        if (index < 4) {
            return uint2(uint(packed[index] & 0x3f), uint(packed[index + 4] & 0x3f));
        }
        const uint scale = uint(packed[index + 4] & 0x0f)
            | (uint(packed[index - 4] >> 6) << 4);
        const uint minimum = uint(packed[index + 4] >> 4)
            | (uint(packed[index] >> 6) << 4);
        return uint2(scale, minimum);
    }

    kernel void freedom_q4k_matvec(
        device const uchar *weights [[buffer(0)]],
        device const float *input [[buffer(1)]],
        device float *output [[buffer(2)]],
        constant uint &rows [[buffer(3)]],
        constant uint &columns [[buffer(4)]],
        uint row [[thread_position_in_grid]]
    ) {
        if (row >= rows) return;
        const uint blocksPerRow = columns / 256;
        float sum = 0.0f;
        for (uint blockIndex = 0; blockIndex < blocksPerRow; ++blockIndex) {
            const uint base = (row * blocksPerRow + blockIndex) * 144;
            const ushort dBits = ushort(weights[base]) | (ushort(weights[base + 1]) << 8);
            const ushort minBits = ushort(weights[base + 2]) | (ushort(weights[base + 3]) << 8);
            const float d = float(as_type<half>(dBits));
            const float dmin = float(as_type<half>(minBits));
            device const uchar *packedScales = weights + base + 4;
            device const uchar *quants = weights + base + 16;
            const uint inputStart = blockIndex * 256;
            for (uint group = 0; group < 4; ++group) {
                const uint2 sm0 = freedom_q4k_scale_min(packedScales, group * 2);
                const uint2 sm1 = freedom_q4k_scale_min(packedScales, group * 2 + 1);
                for (uint index = 0; index < 32; ++index) {
                    const uchar packed = quants[group * 32 + index];
                    const float q0 = float(packed & 0x0f);
                    const float q1 = float(packed >> 4);
                    const float x0 = input[inputStart + group * 64 + index];
                    const float x1 = input[inputStart + group * 64 + index + 32];
                    const float w0 = d * float(sm0.x) * q0 - dmin * float(sm0.y);
                    const float w1 = d * float(sm1.x) * q1 - dmin * float(sm1.y);
                    sum += w0 * x0 + w1 * x1;
                }
            }
        }
        output[row] = sum;
    }


    """

    private static let q6kShader = """
    #include <metal_stdlib>
    using namespace metal;

    kernel void freedom_q6k_matvec(
        device const uchar *weights [[buffer(0)]],
        device const float *input [[buffer(1)]],
        device float *output [[buffer(2)]],
        constant uint &rows [[buffer(3)]],
        constant uint &columns [[buffer(4)]],
        uint row [[thread_position_in_grid]]
    ) {
        if (row >= rows) return;
        const uint blocksPerRow = columns / 256;
        float sum = 0.0f;
        for (uint blockIndex = 0; blockIndex < blocksPerRow; ++blockIndex) {
            const uint base = (row * blocksPerRow + blockIndex) * 210;
            const ushort dBits = ushort(weights[base + 208]) | (ushort(weights[base + 209]) << 8);
            const float d = float(as_type<half>(dBits));
            const uint inputStart = blockIndex * 256;
            for (uint halfIndex = 0; halfIndex < 2; ++halfIndex) {
                for (uint lane = 0; lane < 32; ++lane) {
                    const uint ql0 = uint(weights[base + halfIndex * 64 + lane]);
                    const uint ql1 = uint(weights[base + halfIndex * 64 + lane + 32]);
                    const uint qh = uint(weights[base + 128 + halfIndex * 32 + lane]);
                    const uint scaleBase = halfIndex * 8 + lane / 16;
                    const int q1 = int((ql0 & 0x0f) | ((qh & 0x03) << 4)) - 32;
                    const int q2 = int((ql1 & 0x0f) | (((qh >> 2) & 0x03) << 4)) - 32;
                    const int q3 = int((ql0 >> 4) | (((qh >> 4) & 0x03) << 4)) - 32;
                    const int q4 = int((ql1 >> 4) | (((qh >> 6) & 0x03) << 4)) - 32;
                    const int s1 = int(as_type<char>(weights[base + 192 + scaleBase]));
                    const int s2 = int(as_type<char>(weights[base + 192 + scaleBase + 2]));
                    const int s3 = int(as_type<char>(weights[base + 192 + scaleBase + 4]));
                    const int s4 = int(as_type<char>(weights[base + 192 + scaleBase + 6]));
                    const uint start = inputStart + halfIndex * 128 + lane;
                    sum += d * float(s1 * q1) * input[start];
                    sum += d * float(s2 * q2) * input[start + 32];
                    sum += d * float(s3 * q3) * input[start + 64];
                    sum += d * float(s4 * q4) * input[start + 96];
                }
            }
        }
        output[row] = sum;
    }
    """

    private static let q5kShader = """
    #include <metal_stdlib>
    using namespace metal;

    inline uint2 freedom_q5k_scale_min(device const uchar *packed, uint index) {
        if (index < 4) {
            return uint2(uint(packed[index] & 0x3f), uint(packed[index + 4] & 0x3f));
        }
        const uint scale = uint(packed[index + 4] & 0x0f)
            | (uint(packed[index - 4] >> 6) << 4);
        const uint minimum = uint(packed[index + 4] >> 4)
            | (uint(packed[index] >> 6) << 4);
        return uint2(scale, minimum);
    }

        kernel void freedom_q5k_matvec(
        device const uchar *weights [[buffer(0)]],
        device const float *input [[buffer(1)]],
        device float *output [[buffer(2)]],
        constant uint &rows [[buffer(3)]],
        constant uint &columns [[buffer(4)]],
        uint row [[thread_position_in_grid]]
    ) {
        if (row >= rows) return;
        const uint blocksPerRow = columns / 256;
        float sum = 0.0f;
        for (uint blockIndex = 0; blockIndex < blocksPerRow; ++blockIndex) {
            const uint base = (row * blocksPerRow + blockIndex) * 176;
            const ushort dBits = ushort(weights[base]) | (ushort(weights[base + 1]) << 8);
            const ushort minBits = ushort(weights[base + 2]) | (ushort(weights[base + 3]) << 8);
            const float d = float(as_type<half>(dBits));
            const float dmin = float(as_type<half>(minBits));
            device const uchar *packedScales = weights + base + 4;
            device const uchar *highBits = weights + base + 16;
            device const uchar *quants = weights + base + 48;
            const uint inputStart = blockIndex * 256;
            for (uint group = 0; group < 4; ++group) {
                const uint2 sm0 = freedom_q5k_scale_min(packedScales, group * 2);
                const uint2 sm1 = freedom_q5k_scale_min(packedScales, group * 2 + 1);
                const uchar mask0 = uchar(1u << (group * 2));
                const uchar mask1 = uchar(1u << (group * 2 + 1));
                for (uint index = 0; index < 32; ++index) {
                    const uchar high = highBits[index];
                    const uchar packed = quants[group * 32 + index];
                    const float q0 = float((packed & 0x0f) | ((high & mask0) ? 16 : 0));
                    const float q1 = float((packed >> 4) | ((high & mask1) ? 16 : 0));
                    const float x0 = input[inputStart + group * 64 + index];
                    const float x1 = input[inputStart + group * 64 + index + 32];
                    const float w0 = d * float(sm0.x) * q0 - dmin * float(sm0.y);
                    const float w1 = d * float(sm1.x) * q1 - dmin * float(sm1.y);
                    sum += w0 * x0 + w1 * x1;
                }
            }
        }
        output[row] = sum;
    }
    """

    public init(
        device: MTLDevice? = MTLCreateSystemDefaultDevice(),
        q4kCacheNamespace: String? = nil,
        maximumCachedTensorBytes: Int = 512 * 1024 * 1024
    ) throws {
        guard maximumCachedTensorBytes > 0,
              maximumCachedTensorBytes <= Self.defaultMaximumCachedTensorBytes else {
            throw FreedomMetalError.invalidCacheBudget
        }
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
            guard let q4kFunction = library.makeFunction(name: "freedom_q4k_matvec") else {
                throw FreedomMetalError.shaderCompilationFailed
            }
            self.q4kPipeline = try device.makeComputePipelineState(function: q4kFunction)
            if let q6kLibrary = try? device.makeLibrary(source: Self.q6kShader, options: nil),
               let q6kFunction = q6kLibrary.makeFunction(name: "freedom_q6k_matvec") {
                self.q6kPipeline = try? device.makeComputePipelineState(function: q6kFunction)
            } else {
                self.q6kPipeline = nil
            }
            if let q5kLibrary = try? device.makeLibrary(source: Self.q5kShader, options: nil),
               let q5kFunction = q5kLibrary.makeFunction(name: "freedom_q5k_matvec") {
                self.q5kPipeline = try? device.makeComputePipelineState(function: q5kFunction)
            } else {
                self.q5kPipeline = nil
            }
        } catch {
            throw FreedomMetalError.shaderCompilationFailed
        }
        self.device = device
        self.queue = queue
        self.q4kCacheNamespace = q4kCacheNamespace
        self.maximumCachedTensorBytes = maximumCachedTensorBytes
    }


    /// Executes a compressed Q4_K matrix-vector projection on Metal.
    /// Quantized tensors are copied to a bounded per-executor cache once; if the
    /// cache budget or device allocation is unavailable, nil requests CPU fallback.
    public func multiplyQ4K(
        _ tensor: GGUFTensorDescriptor,
        from data: Data,
        tensorDataStart: Int,
        input: [Float],
        rows: Int,
        columns: Int
    ) throws -> [Float]? {
        guard rows > 0, columns > 0, columns.isMultiple(of: 256),
              rows <= Int(UInt32.max), columns <= Int(UInt32.max),
              rows <= Int.max / columns,
              tensor.dimensions.reversed().elementsEqual([rows, columns]),
              tensor.ggmlType == 12, input.count == columns,
              input.allSatisfy(\.isFinite),
              tensorDataStart >= 0, tensor.offset >= 0,
              tensorDataStart <= data.count,
              tensor.offset <= data.count - tensorDataStart else {
            throw FreedomMetalError.tensorDataInvalid
        }
        let blocksPerRow = columns / 256
        let (blockCount, blockOverflow) = rows.multipliedReportingOverflow(by: blocksPerRow)
        guard !blockOverflow, blockCount <= Int.max / 144 else {
            throw FreedomMetalError.matrixDimensionsInvalid
        }
        let payloadBytes = blockCount * 144
        let payloadStart = tensorDataStart + tensor.offset
        guard payloadStart <= data.count, payloadBytes <= data.count - payloadStart else {
            throw FreedomMetalError.tensorDataInvalid
        }

        guard let q4kCacheNamespace, !q4kCacheNamespace.isEmpty else { return nil }
        let key = "\(q4kCacheNamespace)|\(tensor.name)|\(tensor.offset)|\(tensorDataStart)|\(rows)|\(columns)"
        q4kBufferLock.lock()
        let cached = q4kBuffers[key]
        if cached == nil {
            guard payloadBytes <= maximumCachedTensorBytes - q4kBufferBytes - q5kBufferBytes - q6kBufferBytes else {
                q4kBufferLock.unlock()
                return nil
            }
            // Validate block scales once before caching device memory.
            for block in 0..<blockCount {
                let base = payloadStart + block * 144
                let dBits = UInt16(data[base]) | (UInt16(data[base + 1]) << 8)
                let minBits = UInt16(data[base + 2]) | (UInt16(data[base + 3]) << 8)
                guard Float16(bitPattern: dBits).isFinite,
                      Float16(bitPattern: minBits).isFinite else {
                    q4kBufferLock.unlock()
                    throw FreedomMetalError.tensorDataInvalid
                }
            }
            let created = data.withUnsafeBytes { raw -> MTLBuffer? in
                guard let base = raw.baseAddress else { return nil }
                return device.makeBuffer(
                    bytes: base.advanced(by: payloadStart),
                    length: payloadBytes,
                    options: .storageModeShared
                )
            }
            guard let created else {
                q4kBufferLock.unlock()
                return nil
            }
            q4kBuffers[key] = created
            q4kBufferBytes += payloadBytes
        }
        let weightsBuffer = cached ?? q4kBuffers[key]!
        q4kBufferLock.unlock()

        let inputBytes = input.count * MemoryLayout<Float>.stride
        let outputCount = rows
        let outputBytes = outputCount * MemoryLayout<Float>.stride
        guard let inputBuffer = input.withUnsafeBytes({ raw in
            guard let base = raw.baseAddress else { return nil }
            return device.makeBuffer(bytes: base, length: inputBytes, options: .storageModeShared)
        }), let outputBuffer = device.makeBuffer(length: outputBytes, options: .storageModeShared) else {
            return nil
        }

        var rowCount = UInt32(rows)
        var columnCount = UInt32(columns)
        guard let commandBuffer = queue.makeCommandBuffer(),
              let encoder = commandBuffer.makeComputeCommandEncoder() else {
            throw FreedomMetalError.commandExecutionFailed("Could not create a Q4_K Metal command encoder.")
        }
        encoder.setComputePipelineState(q4kPipeline)
        encoder.setBuffer(weightsBuffer, offset: 0, index: 0)
        encoder.setBuffer(inputBuffer, offset: 0, index: 1)
        encoder.setBuffer(outputBuffer, offset: 0, index: 2)
        encoder.setBytes(&rowCount, length: MemoryLayout<UInt32>.stride, index: 3)
        encoder.setBytes(&columnCount, length: MemoryLayout<UInt32>.stride, index: 4)
        let threadCount = min(64, q4kPipeline.maxTotalThreadsPerThreadgroup)
        let group = MTLSize(width: threadCount, height: 1, depth: 1)
        let groups = MTLSize(width: (rows + threadCount - 1) / threadCount, height: 1, depth: 1)
        encoder.dispatchThreadgroups(groups, threadsPerThreadgroup: group)
        encoder.endEncoding()
        commandBuffer.commit()
        commandBuffer.waitUntilCompleted()
        guard commandBuffer.status == .completed else {
            throw FreedomMetalError.commandExecutionFailed(
                commandBuffer.error?.localizedDescription ?? "Q4_K Metal command buffer did not complete."
            )
        }
        let pointer = outputBuffer.contents().bindMemory(to: Float.self, capacity: outputCount)
        let result = Array(UnsafeBufferPointer(start: pointer, count: outputCount))
        guard result.allSatisfy(\.isFinite) else {
            throw FreedomMetalError.tensorDataInvalid
        }
        return result
    }

    /// Executes a compressed Q5_K matrix-vector projection on Metal.
    /// Quantized tensors are copied to a bounded per-executor cache once; if the
    /// cache budget or device allocation is unavailable, nil requests CPU fallback.
    public func multiplyQ5K(
        _ tensor: GGUFTensorDescriptor,
        from data: Data,
        tensorDataStart: Int,
        input: [Float],
        rows: Int,
        columns: Int
    ) throws -> [Float]? {
        guard let q5kPipeline else { return nil }
        guard rows > 0, columns > 0, columns.isMultiple(of: 256),
              rows <= Int(UInt32.max), columns <= Int(UInt32.max),
              rows <= Int.max / columns,
              tensor.dimensions.reversed().elementsEqual([rows, columns]),
              tensor.ggmlType == 13, input.count == columns,
              input.allSatisfy(\.isFinite),
              tensorDataStart >= 0, tensor.offset >= 0,
              tensorDataStart <= data.count,
              tensor.offset <= data.count - tensorDataStart else {
            throw FreedomMetalError.tensorDataInvalid
        }
        let blocksPerRow = columns / 256
        let (blockCount, blockOverflow) = rows.multipliedReportingOverflow(by: blocksPerRow)
        guard !blockOverflow, blockCount <= Int.max / 176 else {
            throw FreedomMetalError.matrixDimensionsInvalid
        }
        let payloadBytes = blockCount * 176
        let payloadStart = tensorDataStart + tensor.offset
        guard payloadStart <= data.count, payloadBytes <= data.count - payloadStart else {
            throw FreedomMetalError.tensorDataInvalid
        }

        guard let q4kCacheNamespace, !q4kCacheNamespace.isEmpty else { return nil }
        let key = "\(q4kCacheNamespace)|\(tensor.name)|\(tensor.offset)|\(tensorDataStart)|\(rows)|\(columns)"
        q4kBufferLock.lock()
        let cached = q5kBuffers[key]
        if cached == nil {
            guard payloadBytes <= maximumCachedTensorBytes - q5kBufferBytes - q4kBufferBytes - q6kBufferBytes else {
                q4kBufferLock.unlock()
                return nil
            }
            // Validate block scales once before caching device memory.
            for block in 0..<blockCount {
                let base = payloadStart + block * 176
                let dBits = UInt16(data[base]) | (UInt16(data[base + 1]) << 8)
                let minBits = UInt16(data[base + 2]) | (UInt16(data[base + 3]) << 8)
                guard Float16(bitPattern: dBits).isFinite,
                      Float16(bitPattern: minBits).isFinite else {
                    q4kBufferLock.unlock()
                    throw FreedomMetalError.tensorDataInvalid
                }
            }
            let created = data.withUnsafeBytes { raw -> MTLBuffer? in
                guard let base = raw.baseAddress else { return nil }
                return device.makeBuffer(
                    bytes: base.advanced(by: payloadStart),
                    length: payloadBytes,
                    options: .storageModeShared
                )
            }
            guard let created else {
                q4kBufferLock.unlock()
                return nil
            }
            q5kBuffers[key] = created
            q5kBufferBytes += payloadBytes
        }
        let weightsBuffer = cached ?? q5kBuffers[key]!
        q4kBufferLock.unlock()

        let inputBytes = input.count * MemoryLayout<Float>.stride
        let outputCount = rows
        let outputBytes = outputCount * MemoryLayout<Float>.stride
        guard let inputBuffer = input.withUnsafeBytes({ raw in
            guard let base = raw.baseAddress else { return nil }
            return device.makeBuffer(bytes: base, length: inputBytes, options: .storageModeShared)
        }), let outputBuffer = device.makeBuffer(length: outputBytes, options: .storageModeShared) else {
            return nil
        }

        var rowCount = UInt32(rows)
        var columnCount = UInt32(columns)
        guard let commandBuffer = queue.makeCommandBuffer(),
              let encoder = commandBuffer.makeComputeCommandEncoder() else {
            throw FreedomMetalError.commandExecutionFailed("Could not create a Q5_K Metal command encoder.")
        }
        encoder.setComputePipelineState(q5kPipeline)
        encoder.setBuffer(weightsBuffer, offset: 0, index: 0)
        encoder.setBuffer(inputBuffer, offset: 0, index: 1)
        encoder.setBuffer(outputBuffer, offset: 0, index: 2)
        encoder.setBytes(&rowCount, length: MemoryLayout<UInt32>.stride, index: 3)
        encoder.setBytes(&columnCount, length: MemoryLayout<UInt32>.stride, index: 4)
        let threadCount = min(64, q5kPipeline.maxTotalThreadsPerThreadgroup)
        let group = MTLSize(width: threadCount, height: 1, depth: 1)
        let groups = MTLSize(width: (rows + threadCount - 1) / threadCount, height: 1, depth: 1)
        encoder.dispatchThreadgroups(groups, threadsPerThreadgroup: group)
        encoder.endEncoding()
        commandBuffer.commit()
        commandBuffer.waitUntilCompleted()
        guard commandBuffer.status == .completed else {
            throw FreedomMetalError.commandExecutionFailed(
                commandBuffer.error?.localizedDescription ?? "Q5_K Metal command buffer did not complete."
            )
        }
        let pointer = outputBuffer.contents().bindMemory(to: Float.self, capacity: outputCount)
        let result = Array(UnsafeBufferPointer(start: pointer, count: outputCount))
        guard result.allSatisfy(\.isFinite) else {
            throw FreedomMetalError.tensorDataInvalid
        }
        return result
    }

    /// Executes a compressed Q6_K matrix-vector projection on Metal.
    /// If the bounded cache or device allocation is unavailable, nil requests CPU fallback.
    public func multiplyQ6K(
        _ tensor: GGUFTensorDescriptor,
        from data: Data,
        tensorDataStart: Int,
        input: [Float],
        rows: Int,
        columns: Int
    ) throws -> [Float]? {
        guard let q6kPipeline else { return nil }
        guard rows > 0, columns > 0, columns.isMultiple(of: 256),
              rows <= Int(UInt32.max), columns <= Int(UInt32.max),
              rows <= Int.max / columns,
              tensor.dimensions.reversed().elementsEqual([rows, columns]),
              tensor.ggmlType == 14, input.count == columns,
              input.allSatisfy(\.isFinite),
              tensorDataStart >= 0, tensor.offset >= 0,
              tensorDataStart <= data.count,
              tensor.offset <= data.count - tensorDataStart else {
            throw FreedomMetalError.tensorDataInvalid
        }
        let blocksPerRow = columns / 256
        let (blockCount, blockOverflow) = rows.multipliedReportingOverflow(by: blocksPerRow)
        guard !blockOverflow, blockCount <= Int.max / 210 else {
            throw FreedomMetalError.matrixDimensionsInvalid
        }
        let payloadBytes = blockCount * 210
        let payloadStart = tensorDataStart + tensor.offset
        guard payloadStart <= data.count, payloadBytes <= data.count - payloadStart else {
            throw FreedomMetalError.tensorDataInvalid
        }
        guard let q4kCacheNamespace, !q4kCacheNamespace.isEmpty else { return nil }
        let key = "\(q4kCacheNamespace)|\(tensor.name)|\(tensor.offset)|\(tensorDataStart)|\(rows)|\(columns)"
        q4kBufferLock.lock()
        let cached = q6kBuffers[key]
        if cached == nil {
            let cachedBytes = q4kBufferBytes + q5kBufferBytes + q6kBufferBytes
            guard payloadBytes <= maximumCachedTensorBytes - cachedBytes else {
                q4kBufferLock.unlock()
                return nil
            }
            for block in 0..<blockCount {
                let base = payloadStart + block * 210
                let dBits = UInt16(data[base + 208]) | (UInt16(data[base + 209]) << 8)
                guard Float16(bitPattern: dBits).isFinite else {
                    q4kBufferLock.unlock()
                    throw FreedomMetalError.tensorDataInvalid
                }
            }
            let created = data.withUnsafeBytes { raw -> MTLBuffer? in
                guard let base = raw.baseAddress else { return nil }
                return device.makeBuffer(bytes: base.advanced(by: payloadStart),
                                         length: payloadBytes, options: .storageModeShared)
            }
            guard let created else {
                q4kBufferLock.unlock()
                return nil
            }
            q6kBuffers[key] = created
            q6kBufferBytes += payloadBytes
        }
        let weightsBuffer = cached ?? q6kBuffers[key]!
        q4kBufferLock.unlock()

        let inputBytes = input.count * MemoryLayout<Float>.stride
        let outputBytes = rows * MemoryLayout<Float>.stride
        guard let inputBuffer = input.withUnsafeBytes({ raw -> MTLBuffer? in
            guard let base = raw.baseAddress else { return nil }
            return device.makeBuffer(bytes: base, length: inputBytes, options: .storageModeShared)
        }), let outputBuffer = device.makeBuffer(length: outputBytes, options: .storageModeShared) else {
            return nil
        }
        var rowCount = UInt32(rows)
        var columnCount = UInt32(columns)
        guard let commandBuffer = queue.makeCommandBuffer(),
              let encoder = commandBuffer.makeComputeCommandEncoder() else {
            throw FreedomMetalError.commandExecutionFailed("Could not create a Q6_K Metal command encoder.")
        }
        encoder.setComputePipelineState(q6kPipeline)
        encoder.setBuffer(weightsBuffer, offset: 0, index: 0)
        encoder.setBuffer(inputBuffer, offset: 0, index: 1)
        encoder.setBuffer(outputBuffer, offset: 0, index: 2)
        encoder.setBytes(&rowCount, length: MemoryLayout<UInt32>.stride, index: 3)
        encoder.setBytes(&columnCount, length: MemoryLayout<UInt32>.stride, index: 4)
        let threadCount = min(64, q6kPipeline.maxTotalThreadsPerThreadgroup)
        let group = MTLSize(width: threadCount, height: 1, depth: 1)
        let groups = MTLSize(width: (rows + threadCount - 1) / threadCount, height: 1, depth: 1)
        encoder.dispatchThreadgroups(groups, threadsPerThreadgroup: group)
        encoder.endEncoding()
        commandBuffer.commit()
        commandBuffer.waitUntilCompleted()
        guard commandBuffer.status == .completed else {
            throw FreedomMetalError.commandExecutionFailed(
                commandBuffer.error?.localizedDescription ?? "Q6_K Metal command buffer did not complete."
            )
        }
        let pointer = outputBuffer.contents().bindMemory(to: Float.self, capacity: rows)
        let result = Array(UnsafeBufferPointer(start: pointer, count: rows))
        guard result.allSatisfy(\.isFinite) else { throw FreedomMetalError.tensorDataInvalid }
        return result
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
