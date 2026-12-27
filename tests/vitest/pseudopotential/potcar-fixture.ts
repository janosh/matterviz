// A made-up POTCAR of a hydrogen-like ion in VASP's layout: 1s partial wave up to 1.5 Å, its
// Gaussian projector, and a smeared ion of charge 3 as local potential. Real files are licensed.
import { BOHR_TO_ANGSTROM, HARTREE_TO_EV } from '#lib/constants.ts'

export const POTCAR_Z = 3
export const SMEARING = 0.4 // Å
export const EXTENT = 0.8 // Å, of the projector
const Q_MAX = 60 // 1/Å
const N_Q = 1000
const table = (values: number[]) =>
  values
    // two digits in the exponent, like Fortran
    .map((value) =>
      value
        .toExponential(12)
        .replace(/e(?<sign>[+-])(?=\d$)/, `E$<sign>0`)
        .toUpperCase(),
    )
    .join(` `)
const q_table = (at: (q: number) => number) =>
  table(Array.from({ length: N_Q }, (_, idx) => at((idx * Q_MAX) / N_Q)))

// `grid_end` in Å: where the partial waves stop
export function potcar({
  element = `H`,
  title = `PAW_PBE H 01Jan2000`,
  grid_end = 1.5,
} = {}): string {
  const grid = Array.from({ length: 300 }, (_, idx) => 1e-4 * (grid_end / 1e-4) ** (idx / 299))
  const wave = grid.map((radius) => {
    const bohr = radius / BOHR_TO_ANGSTROM
    return (2 * bohr * Math.exp(-bohr)) / Math.sqrt(BOHR_TO_ANGSTROM)
  })
  const ion = 4 * Math.PI * POTCAR_Z * HARTREE_TO_EV * BOHR_TO_ANGSTROM
  const smear = (q: number) => Math.exp(-((q * SMEARING) ** 2) / 4)
  const projector = Array.from(
    { length: 100 },
    (_, idx) => Math.cos((Math.PI * idx) / 200) ** 2,
  )
  return `  ${title}
   3.00000000000000
 parameters from PSCTR are:
   VRHFIN =${element}: 1s
   LEXCH  = PE
   TITEL  = ${title}
   LULTRA =        F    use ultrasoft PP ?
   POMASS =    1.000; ZVAL   =    3.000    mass and valenz
   ENMAX  =  250.000; ENMIN  =  200.000 eV

   Atomic configuration
    2 entries
     n  l   j            E        occ.
     1  0  0.50       -13.6000   1.0000
     2  1  0.50        -3.4000   0.0000
   Description
     l       E           TYP  RCUT    TYP  RCUT
     1     -3.4000000      7  1.900
     0    -13.6000000     23  1.100   23  1.300
     0      6.8000000     23  1.100
   Error from kinetic energy argument (eV)
   NDATA  =        4
   STEP   =   20.000   1.050
  5.77      0.925     0.988E-01  0.00
END of PSCTR-controll parameters
 local part
   ${Q_MAX}.0
  ${q_table((q) => (q === 0 ? (ion * SMEARING ** 2) / 4 : (ion * (1 - smear(q))) / q ** 2))}
 gradient corrections used for XC
           5
 core charge-density (partial)
  ${q_table(smear)}
 atomic pseudo charge-density
  ${q_table((q) => POTCAR_Z * smear(q))}
   24.7554104503839      T
 Non local Part
           0           2   ${EXTENT}
   7.84380438948275       -1.80933463013800D-002  -1.80933463013800D-002
  -2.86297815060641
${` Reciprocal Space Part
  ${table(projector)}
 Real Space Part
  ${table(projector)}
`.repeat(2)} PAW radial sets
         300  0.721520152002726
(5E20.12)
 grid
  ${table(grid)}
 aepotential
  ${table(grid)}
${` pseudo wavefunction
  ${table(wave)}
 ae wavefunction
  ${table(wave.map((value) => 2 * value))}
`.repeat(2)} End of Dataset
`
}
