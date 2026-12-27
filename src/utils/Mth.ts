// Mirrors vanilla 1.21.4 net.minecraft.util.Mth (floor, the only Mth method the pathfinder uses).
export const Mth = {
  floor (value: number): number {
    // Same as net.minecraft.util.Mth.floor: (int) cast truncates toward zero, then step down
    // for negative fractional values.
    let i: number
    if (Number.isNaN(value)) {
      i = 0
    } else if (value <= -2147483648) {
      i = -2147483648
    } else if (value >= 2147483647) {
      i = 2147483647
    } else {
      i = Math.trunc(value)
    }
    return value < i ? i - 1 : i
  }
}
