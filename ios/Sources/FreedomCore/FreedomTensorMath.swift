/// Narrow matrix-multiplication boundary for first-party CPU or Metal execution.
public protocol FreedomMatrixMultiplying: Sendable {
    func multiply(
        lhs: [Float],
        rhs: [Float],
        rows: Int,
        inner: Int,
        columns: Int
    ) throws -> [Float]
}

import Foundation

public enum FreedomTensorMathError: Error, Equatable {
    case invalidShape
    case invalidParameter
    case nonFiniteInput
}

/// Deterministic first-party CPU reference operations for validating native GPU kernels
/// and providing a safe fallback on platforms without Metal.
public enum FreedomTensorMath {
    public static func add(_ lhs: [Float], _ rhs: [Float]) throws -> [Float] {
        guard !lhs.isEmpty, lhs.count == rhs.count else {
            throw FreedomTensorMathError.invalidShape
        }
        try validateFinite(lhs)
        try validateFinite(rhs)
        let output = zip(lhs, rhs).map { $0 + $1 }
        try validateFinite(output)
        return output
    }

    public static func multiplyElementwise(_ lhs: [Float], _ rhs: [Float]) throws -> [Float] {
        guard !lhs.isEmpty, lhs.count == rhs.count else {
            throw FreedomTensorMathError.invalidShape
        }
        try validateFinite(lhs)
        try validateFinite(rhs)
        let output = zip(lhs, rhs).map { $0 * $1 }
        try validateFinite(output)
        return output
    }

    public static func silu(_ input: [Float]) throws -> [Float] {
        guard !input.isEmpty else { throw FreedomTensorMathError.invalidShape }
        try validateFinite(input)
        let output = input.map { value in
            let sigmoid: Float
            if value >= 0 {
                sigmoid = 1 / (1 + exp(-value))
            } else {
                let exponential = exp(value)
                sigmoid = exponential / (1 + exponential)
            }
            return value * sigmoid
        }
        try validateFinite(output)
        return output
    }

    public static func softmax(_ input: [Float]) throws -> [Float] {
        guard !input.isEmpty else { throw FreedomTensorMathError.invalidShape }
        try validateFinite(input)
        let maximum = input.max()!
        let exponentials = input.map { exp($0 - maximum) }
        let denominator = exponentials.reduce(0, +)
        guard denominator.isFinite, denominator > 0 else {
            throw FreedomTensorMathError.nonFiniteInput
        }
        let output = exponentials.map { $0 / denominator }
        try validateFinite(output)
        return output
    }

    public static func rmsNorm(
        _ input: [Float],
        weights: [Float],
        epsilon: Float = 1e-5
    ) throws -> [Float] {
        guard !input.isEmpty, input.count == weights.count else {
            throw FreedomTensorMathError.invalidShape
        }
        guard epsilon.isFinite, epsilon > 0 else {
            throw FreedomTensorMathError.invalidParameter
        }
        try validateFinite(input)
        try validateFinite(weights)
        let meanSquare = input.reduce(Float.zero) { $0 + $1 * $1 } / Float(input.count)
        guard meanSquare.isFinite else { throw FreedomTensorMathError.nonFiniteInput }
        let inverse = 1 / sqrt(meanSquare + epsilon)
        guard inverse.isFinite else { throw FreedomTensorMathError.nonFiniteInput }
        let output = zip(input, weights).map { $0 * inverse * $1 }
        try validateFinite(output)
        return output
    }

    /// Applies interleaved RoPE pairs to contiguous [headCount, headDimension] values.
    public static func applyRoPE(
        _ input: [Float],
        headCount: Int,
        headDimension: Int,
        position: Int,
        theta: Float = 10_000
    ) throws -> [Float] {
        guard headCount > 0, headDimension > 0, headDimension.isMultiple(of: 2),
              position >= 0, headCount <= Int.max / headDimension,
              input.count == headCount * headDimension else {
            throw FreedomTensorMathError.invalidShape
        }
        guard theta.isFinite, theta > 0 else {
            throw FreedomTensorMathError.invalidParameter
        }
        try validateFinite(input)
        var output = input
        for head in 0..<headCount {
            let base = head * headDimension
            for pair in 0..<(headDimension / 2) {
                let exponent = Float(2 * pair) / Float(headDimension)
                let angle = Float(position) / pow(theta, exponent)
                let cosine = cos(angle)
                let sine = sin(angle)
                let evenIndex = base + pair * 2
                let oddIndex = evenIndex + 1
                let even = input[evenIndex]
                let odd = input[oddIndex]
                output[evenIndex] = even * cosine - odd * sine
                output[oddIndex] = even * sine + odd * cosine
            }
        }
        try validateFinite(output)
        return output
    }

    public static func matrixMultiply(
        lhs: [Float],
        rhs: [Float],
        rows: Int,
        inner: Int,
        columns: Int
    ) throws -> [Float] {
        guard rows > 0, inner > 0, columns > 0,
              rows <= Int.max / inner, inner <= Int.max / columns,
              rows <= Int.max / columns,
              lhs.count == rows * inner, rhs.count == inner * columns else {
            throw FreedomTensorMathError.invalidShape
        }
        try validateFinite(lhs)
        try validateFinite(rhs)
        var output = [Float](repeating: 0, count: rows * columns)
        for row in 0..<rows {
            for column in 0..<columns {
                var sum: Float = 0
                for index in 0..<inner {
                    sum += lhs[row * inner + index] * rhs[index * columns + column]
                }
                guard sum.isFinite else { throw FreedomTensorMathError.nonFiniteInput }
                output[row * columns + column] = sum
            }
        }
        return output
    }

    private static func validateFinite(_ values: [Float]) throws {
        guard values.allSatisfy(\.isFinite) else {
            throw FreedomTensorMathError.nonFiniteInput
        }
    }
}
