
-- Seal coroutine enrollment synchronously at the literal end of the fused chunk. Every legitimate
-- static Wails thread above has already been handed to the private scheduler wrapper, even though
-- its body will only start after this top-level chunk yields. Deferring this lock through another
-- CreateThread/Wait(0) left one scheduler window in which an already-running executor coroutine
-- could call the still-public wrapper and get its own child entered into WailsCoroutines.
if Trusted.type(Trusted.lockPublicThreadCreation) == 'function' then
    Trusted.lockPublicThreadCreation()
end
