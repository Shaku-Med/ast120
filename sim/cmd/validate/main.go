// Command validate prints the analytic vs simulated table and exits non-zero on any failure.
package main

import (
	"fmt"
	"os"

	"ast120/sim"
)

func main() {
	failed, group := 0, ""
	for _, c := range sim.Validate() {
		if c.Group != group {
			group = c.Group
			fmt.Printf("\n%s\n", group)
		}
		status := "pass"
		if !c.Pass() {
			status = "FAIL"
			failed++
		}
		bound := fmt.Sprintf("err %.4f%%, tol %.3g%%", c.RelErr()*100, c.Tol*100)
		if c.Limit {
			bound = "must be ≤ expected"
		}
		fmt.Printf("  %s  %-48s expected %14.6g  got %14.6g %-4s  %s\n",
			status, c.Name, c.Expected, c.Got, c.Unit, bound)
	}
	if failed > 0 {
		fmt.Printf("\n%d check(s) failed\n", failed)
		os.Exit(1)
	}
	fmt.Println("\nall checks passed")
}
